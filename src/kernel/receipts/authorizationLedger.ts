import { existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type {
AuthorizationToken,
AuthorizationVerdict,
} from '../../contracts/ports/receipts/authorizationToken.ts';
import { DurableJsonlAppender } from '../util/durableJsonlAppender.ts';
import { JsonlLines } from '../util/jsonlLines.ts';
import { AuthorizationLedgerError } from "./authorizationLedger/authorizationLedgerError.ts";
export type { AuthorizationIssueRequest } from "./authorizationLedger/authorizationIssueRequest.ts";
export { AuthorizationLedgerError } from "./authorizationLedger/authorizationLedgerError.ts";

import type { AuthorizationIssueRequest } from "./authorizationLedger/authorizationIssueRequest.ts";

import type { AuthorizationEntry } from "./authorizationLedger/authorizationEntry.ts";

/**
 * 单次授权台账（append-only JSONL）。
 *
 * `issue` 在执行前签发；`consume` 在工具执行前把令牌标记为已用并落盘。
 * 构造时重放既有条目并校验（未知 consume / 重复 issue / 坏行都 fail-closed）。
 */
export class AuthorizationLedger {
  private readonly tokens = new Map<string, AuthorizationToken>();
  /**
   * 历史签发过的全部 authorizationId（含已消费/已过期清扫的）。
   *
   * 2026-11-11 审计 P1：过期令牌会被 `pruneExpired` 移出 `tokens`，若 `issue` 只查
   * `tokens`，同一 decisionId 过期后可再次签发——文件里出现第二条 issue 行，下次
   * `open()` 重放即抛 duplicate，整个台账永久打不开（fail-closed 变成拒绝服务）。
   * 唯一性口径必须与重放口径一致：**签发过的 ID 永不重签**，过期只影响 consume 判定。
   */
  private readonly seenIds = new Set<string>();
  /** 每 N 次签发做一次过期清扫（摊还，避免每次 O(n) 扫描）。 */
  private issueSweepCount = 0;

  /** 持久化写入器（2026-11-12 审计：追加式账本统一 fsync + 撕裂尾行自愈；其路径即台账路径）。 */
  private readonly appender: DurableJsonlAppender;
  /** 跨进程认领目录（原子 `mkdir` = 单赢家；防止两个进程同时签发/消费同一令牌）。 */
  private readonly claimsRoot: string;

  private constructor(path: string) {
    this.appender = new DurableJsonlAppender(path);
    this.claimsRoot = `${path}.claims`;
    // 认领目录必须可建：建不出来就无法保证跨进程单次授权，构造即 fail-closed。
    mkdirSync(this.claimsRoot, { recursive: true });
    // 读路径前自愈：重放先于任何 append，残行不先修会在重放处 fail-closed 抛错。
    this.appender.repairSync();
  }

  /**
   * 原子认领一次消费（跨进程单赢家）。
   *
   * `mkdir` 在 Windows/POSIX 都是原子的；EEXIST 与其它错误一律视为「未认领成功」——
   * 宁可让本次调用 fail-closed，也不放行一次可能重复的执行。
   * 只用于 `consume`：`issue` 的重复由重放口径（seenIds）判定；把 issue 也做成永久认领
   * 会让「撕裂尾行恢复后重新签发同一 id」永远失败（M48 判据）。
   * @param authorizationId 令牌 ID。
   * @returns 本进程首次认领时为 true。
   */
  private claimConsume(authorizationId: string): boolean {
    const key = createHash('sha256').update(`consume\u0000${authorizationId}`).digest('hex');
    try {
      mkdirSync(join(this.claimsRoot, key));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 打开（或创建）授权台账。
   * @param path JSONL 路径。
   * @param now 过期判定时钟（毫秒；测试可注入，缺省 `Date.now`）。
   * @returns 台账实例（已流式重放既有条目，过期令牌不再驻留内存）。
   * @throws AuthorizationLedgerError 坏行/重复/悬空 consume。
   */
  public static open(
    path: string,
    now: () => number = Date.now,
  ): AuthorizationLedger {
    const ledger = new AuthorizationLedger(path);
    if (!existsSync(path)) return ledger;
    JsonlLines.forEach(path, (line) => {
      if (line.trim() === '') return;
      // 撕裂尾行自愈标记：如实跳过，不当授权条目解析。
      if (DurableJsonlAppender.isTombstone(line)) return;
      let entry: AuthorizationEntry;
      try {
        entry = JSON.parse(line) as AuthorizationEntry;
      } catch {
        throw new AuthorizationLedgerError(`malformed authorization ledger line in ${path}`);
      }
      if (entry.kind === 'issue') {
        if (ledger.tokens.has(entry.token.authorizationId)) {
          throw new AuthorizationLedgerError(
            `duplicate authorization issue: ${entry.token.authorizationId}`,
          );
        }
        ledger.tokens.set(entry.token.authorizationId, entry.token);
        ledger.seenIds.add(entry.token.authorizationId);
        return;
      }
      if (entry.kind === 'consume') {
        const token = ledger.tokens.get(entry.authorizationId);
        if (token === undefined) {
          throw new AuthorizationLedgerError(
            `consume without issue: ${entry.authorizationId}`,
          );
        }
        if (token.usedAt !== undefined) {
          throw new AuthorizationLedgerError(
            `authorization consumed twice: ${entry.authorizationId}`,
          );
        }
        ledger.tokens.set(entry.authorizationId, { ...token, usedAt: entry.usedAt });
        return;
      }
      throw new AuthorizationLedgerError(`unknown authorization entry kind in ${path}`);
    });
    // 过期令牌（含已消费）不再参与任何判定：文件保留完整历史，内存只留有效期内的令牌。
    ledger.pruneExpired(now());
    return ledger;
  }

  /**
   * 会话授权台账默认路径：`<workspace>/.attestkern/audit/authorizations/<safe-session>.jsonl`。
   * @param workspaceRoot 工作区根。
   * @param sessionId 会话 ID。
   * @returns 绝对路径。
   */
  public static pathFor(workspaceRoot: string, sessionId: string): string {
    const safe = sessionId.replace(/[^a-zA-Z0-9._-]/gu, '_');
    return join(
      workspaceRoot,
      '.attestkern',
      'audit',
      'authorizations',
      `${safe}.jsonl`,
    );
  }

  /**
   * 签发单次授权令牌。
   * @param request 决策/请求摘要/策略快照。
   * @returns 不可变令牌。
   * @throws AuthorizationLedgerError 同一 decisionId 重复签发。
   */
  public issue(request: AuthorizationIssueRequest): AuthorizationToken {
    const authorizationId = `auth:${request.decisionId}`;
    // 与重放口径同源：签发过的 ID 永不重签（含已过期/已消费的）——否则文件出现
    // 第二条 issue 行，下次 open() 重放抛 duplicate，台账永久打不开。
    if (this.seenIds.has(authorizationId)) {
      throw new AuthorizationLedgerError(`duplicate authorization: ${authorizationId}`);
    }
    const now = request.now ?? new Date();
    const token: AuthorizationToken = {
      authorizationId,
      decisionId: request.decisionId,
      requestDigest: request.requestDigest,
      policySnapshotHash: request.policySnapshotHash,
      issuedAt: now.toISOString(),
      validUntil: new Date(now.getTime() + (request.ttlSeconds ?? 60) * 1000).toISOString(),
    };
    this.append({ kind: 'issue', token });
    this.tokens.set(authorizationId, token);
    this.seenIds.add(authorizationId);
    this.issueSweepCount += 1;
    if (this.issueSweepCount % 256 === 0) {
      // 摊还清扫：过期令牌不再能通过任何校验，删出内存不影响正确性（文件仍保留）。
      this.pruneExpired(Date.now());
    }
    return token;
  }

  /**
   * 消费令牌（执行前调用；成功后同令牌不可复用）。
   * @param authorizationId 令牌 ID。
   * @param requestDigest 本次请求摘要。
   * @param policySnapshotHash 当前策略快照哈希。
   * @param now 校验时钟（测试注入）。
   * @returns 结论；失败不写 usedAt。
   */
  public consume(
    authorizationId: string,
    requestDigest: string,
    policySnapshotHash: string,
    now: Date = new Date(),
  ): AuthorizationVerdict {
    const token = this.tokens.get(authorizationId);
    if (token === undefined) {
      return { ok: false, code: 'UNKNOWN', detail: authorizationId };
    }
    if (token.usedAt !== undefined) {
      return { ok: false, code: 'REUSED', detail: token.usedAt };
    }
    const at = now.getTime();
    if (at < Date.parse(token.issuedAt)) {
      return { ok: false, code: 'NOT_YET_VALID', detail: token.issuedAt };
    }
    if (at >= Date.parse(token.validUntil)) {
      // 过期即失去全部判定意义：从内存移除（历史仍在 JSONL 里）。
      this.tokens.delete(authorizationId);
      return { ok: false, code: 'EXPIRED', detail: token.validUntil };
    }
    if (token.requestDigest !== requestDigest) {
      return { ok: false, code: 'REQUEST_MISMATCH', detail: 'requestDigest' };
    }
    if (token.policySnapshotHash !== policySnapshotHash) {
      return { ok: false, code: 'SNAPSHOT_MISMATCH', detail: 'policySnapshotHash' };
    }
    // 跨进程一次性消费：内存里的 usedAt 只覆盖本进程；原子认领让并发进程只有一个能执行。
    if (!this.claimConsume(authorizationId)) {
      return { ok: false, code: 'REUSED', detail: 'claimed-by-another-process' };
    }
    const usedAt = now.toISOString();
    this.append({ kind: 'consume', authorizationId, usedAt });
    this.tokens.set(authorizationId, { ...token, usedAt });
    return { ok: true };
  }

  /**
   * 取令牌（只读）。
   * @param authorizationId 令牌 ID。
   * @returns 令牌或 undefined。
   */
  public token(authorizationId: string): AuthorizationToken | undefined {
    return this.tokens.get(authorizationId);
  }

  /** 全部令牌（只读副本，按签发顺序）。 */
  public entries(): readonly AuthorizationToken[] {
    return [...this.tokens.values()];
  }

  /**
   * 清理过期令牌（内存有界；文件历史不删）。
   * @param nowMs 当前毫秒时间戳。
   * @returns 清理条数。
   */
  private pruneExpired(nowMs: number): number {
    let removed = 0;
    for (const [id, token] of [...this.tokens]) {
      if (Date.parse(token.validUntil) <= nowMs) {
        this.tokens.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  private append(entry: AuthorizationEntry): void {
    this.appender.appendSync(JSON.stringify(entry));
  }
}
