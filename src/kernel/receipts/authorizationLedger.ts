import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type {
  AuthorizationToken,
  AuthorizationVerdict,
} from '../../contracts/ports/receipts/authorizationToken.ts';

/** 授权台账损坏/重复写入（fail-closed）。 */
export class AuthorizationLedgerError extends Error {
  public readonly code = 'AUTHORIZATION_LEDGER_INVALID';

  /**
   * @param detail 可读细节。
   */
  public constructor(detail: string) {
    super(detail);
    this.name = 'AuthorizationLedgerError';
  }
}

/** 签发请求。 */
export interface AuthorizationIssueRequest {
  readonly decisionId: string;
  readonly requestDigest: string;
  readonly policySnapshotHash: string;
  /** 有效期秒（缺省 60）。 */
  readonly ttlSeconds?: number | undefined;
  /** 签发时钟（测试注入）。 */
  readonly now?: Date | undefined;
}

/** 一行授权台账。 */
type AuthorizationEntry =
  | { readonly kind: 'issue'; readonly token: AuthorizationToken }
  | { readonly kind: 'consume'; readonly authorizationId: string; readonly usedAt: string };

/**
 * 单次授权台账（append-only JSONL）。
 *
 * `issue` 在执行前签发；`consume` 在工具执行前把令牌标记为已用并落盘。
 * 构造时重放既有条目并校验（未知 consume / 重复 issue / 坏行都 fail-closed）。
 */
export class AuthorizationLedger {
  private readonly tokens = new Map<string, AuthorizationToken>();

  private constructor(private readonly path: string) {}

  /**
   * 打开（或创建）授权台账。
   * @param path JSONL 路径。
   * @returns 台账实例（已重放既有条目）。
   * @throws AuthorizationLedgerError 坏行/重复/悬空 consume。
   */
  public static open(path: string): AuthorizationLedger {
    const ledger = new AuthorizationLedger(path);
    if (!existsSync(path)) return ledger;
    const text = readFileSync(path, 'utf8');
    for (const line of text.split(/\r?\n/u)) {
      if (line.trim() === '') continue;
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
        continue;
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
        continue;
      }
      throw new AuthorizationLedgerError(`unknown authorization entry kind in ${path}`);
    }
    return ledger;
  }

  /**
   * 会话授权台账默认路径：`<workspace>/.omniharness/audit/authorizations/<safe-session>.jsonl`。
   * @param workspaceRoot 工作区根。
   * @param sessionId 会话 ID。
   * @returns 绝对路径。
   */
  public static pathFor(workspaceRoot: string, sessionId: string): string {
    const safe = sessionId.replace(/[^a-zA-Z0-9._-]/gu, '_');
    return join(
      workspaceRoot,
      '.omniharness',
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
    if (this.tokens.has(authorizationId)) {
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

  private append(entry: AuthorizationEntry): void {
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
  }
}
