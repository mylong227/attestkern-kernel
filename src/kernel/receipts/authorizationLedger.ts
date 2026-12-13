import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type {
AuthorizationToken,
AuthorizationVerdict,
} from '../../contracts/ports/receipts/authorizationToken.ts';
import { FileLock } from '../util/concurrency/fileLock.ts';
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
 *
 * 跨进程：`issue` / `consume` 在**同一把文件锁**内先按磁盘签名决定是否重放，再追加。
 * 两个进程同时签发同一 ID 或消费同一令牌时，后到者会看到前者的落盘结果并 fail-closed；
 * 锁内重放同时保留「撕裂尾行恢复后重新签发」语义（磁盘上没有该 issue 行即可重签）。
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
  /** 台账路径（锁目标与磁盘签名都按它取）。 */
  private readonly path: string;
  /** 过期判定时钟（测试可注入）。 */
  private readonly now: () => number;
  /**
   * 跨进程文件锁：临界区只有「重放 + 一次追加」，等待上限取短值（拿不到即 fail-closed，
   * 不把工具执行阻塞在长自旋上）。
   */
  private readonly lock: FileLock;
  /** 上一次已重放磁盘状态的签名（size:mtimeMs）；变化即重放。 */
  private signature: string | undefined;

  private constructor(path: string, now: () => number) {
    this.path = path;
    this.now = now;
    this.appender = new DurableJsonlAppender(path);
    this.lock = new FileLock(path, { waitMs: 50, leaseMs: 5_000 });
    // 读路径前自愈：重放先于任何 append，残行不先修会在重放处 fail-closed 抛错。
    this.appender.repairSync();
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
    const ledger = new AuthorizationLedger(path, now);
    ledger.replay();
    return ledger;
  }

  /**
   * 从磁盘重放全量条目（先清空内存，避免外部删除的条目仍留在缓存）。
   * @returns 无返回值。
   */
  private replay(): void {
    this.tokens.clear();
    this.seenIds.clear();
    // 先取签名再读：读期间别的进程若追加，下一次 reloadIfChanged 会因签名变化再重放。
    this.signature = AuthorizationLedger.signatureOf(this.path);
    if (!existsSync(this.path)) return;
    const path = this.path;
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
        if (this.tokens.has(entry.token.authorizationId)) {
          throw new AuthorizationLedgerError(
            `duplicate authorization issue: ${entry.token.authorizationId}`,
          );
        }
        this.tokens.set(entry.token.authorizationId, entry.token);
        this.seenIds.add(entry.token.authorizationId);
        return;
      }
      if (entry.kind === 'consume') {
        const token = this.tokens.get(entry.authorizationId);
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
        this.tokens.set(entry.authorizationId, { ...token, usedAt: entry.usedAt });
        return;
      }
      throw new AuthorizationLedgerError(`unknown authorization entry kind in ${path}`);
    });
    // 过期令牌（含已消费）不再参与任何判定：文件保留完整历史，内存只留有效期内的令牌。
    this.pruneExpired(this.now());
  }

  /**
   * 磁盘签名（size + mtime）；文件不存在时为 undefined。
   * @param path 台账路径。
   * @returns 签名字符串或 undefined。
   */
  private static signatureOf(path: string): string | undefined {
    try {
      const info = statSync(path);
      return `${String(info.size)}:${String(info.mtimeMs)}`;
    } catch {
      return undefined;
    }
  }

  /**
   * 磁盘签名变化时重放（调用方必须已持锁）。
   * @returns 无返回值。
   */
  private reloadIfChanged(): void {
    if (AuthorizationLedger.signatureOf(this.path) === this.signature) return;
    this.replay();
  }

  /**
   * 在跨进程锁内执行一次台账变更：fencing → 自愈 → 按签名重放 → 任务。
   * @param task 变更任务（读写内存状态 + 追加一行）。
   * @returns 任务结果。
   * @throws AuthorizationLedgerError 等锁失败（fail-closed，不静默跳过）。
   */
  private withLockedMutation<T>(task: () => T): T {
    let result: T | undefined;
    const ran = this.lock.withLock((guard) => {
      guard();
      this.appender.repairSync();
      this.reloadIfChanged();
      result = task();
    });
    if (!ran) {
      throw new AuthorizationLedgerError(
        `authorization ledger busy（另一个进程正在写）: ${this.path}`,
      );
    }
    return result as T;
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
    return this.withLockedMutation(() => {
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
    });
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
    return this.withLockedMutation<AuthorizationVerdict>(() => {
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
      const usedAt = now.toISOString();
      this.append({ kind: 'consume', authorizationId, usedAt });
      this.tokens.set(authorizationId, { ...token, usedAt });
      return { ok: true };
    });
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

  /**
   * 追加一行并推进磁盘签名。
   * @param entry 授权条目。
   * @returns 无返回值。
   */
  private append(entry: AuthorizationEntry): void {
    this.appender.appendSync(JSON.stringify(entry));
    this.signature = AuthorizationLedger.signatureOf(this.path);
  }
}
