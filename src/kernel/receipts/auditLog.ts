import { closeSync, existsSync, fsyncSync, openSync, readFileSync, statSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { AuditChainReport } from '../../contracts/ports/server/auditChainReport.ts';
import type { AuditEvent } from '../../contracts/ports/server/auditEvent.ts';
import type { AuditLogOptions } from '../../contracts/ports/server/auditLogOptions.ts';
import { AuditChainFieldGuard } from '../observability/auditChainFieldGuard.ts';
import { AtomicFileWriter } from '../util/concurrency/atomicFileWriter.ts';
import { FileLock } from '../util/concurrency/fileLock.ts';
import { DurableJsonlAppender } from '../util/durableJsonlAppender.ts';
import { ErrorMessage } from '../util/errorMessage.ts';
import { HashChainSequenceVerifier } from '../util/hashChainSequenceVerifier.ts';
import { HashChain } from '../util/hashChain.ts';
import { JsonlTailScanner } from '../util/jsonlTailScanner.ts';
import { log } from '../util/logger.ts';
import { Shape } from '../util/shapeGuard/shape.ts';
import type { AuditWindow } from './auditLog/auditWindow.ts';

/** JSONL 文件审计链：锁内续链、sidecar 尾锚与 fail-closed 有界复核。 */
export class AuditLog {
  private static readonly SEP = '\u0000';
  private static readonly DEFAULT_MAX_READ_BYTES = 8 * 1024 * 1024;
  private static readonly HASH = /^[a-f0-9]{64}$/u;
  private static readonly EVENT_SHAPE = Shape.objectOf({
    type: Shape.isString,
    ts: Shape.optional(Shape.isString),
    sessionId: Shape.optional(Shape.isString),
    actor: Shape.optional(Shape.isString),
    seq: Shape.optional(Shape.isNonNegativeInt),
    prev: Shape.optional(Shape.isString),
    hash: Shape.optional(Shape.isString),
  });

  private readonly target: string | undefined;
  private readonly hmacKey: string | undefined;
  private readonly durable: boolean;
  private readonly maxReadBytes: number;
  private readonly appender: DurableJsonlAppender | undefined;
  private readonly lock: FileLock | undefined;
  private seq = 0;
  private prev = HashChain.GENESIS;
  private closed = false;

  /**
   * @param options 目标路径、HMAC 密钥、耐久写入与读取窗口。
   */
  public constructor(options: AuditLogOptions = {}) {
    this.hmacKey = options.hmacKey;
    this.durable = options.durable === true;
    this.maxReadBytes = options.maxReadBytes ?? AuditLog.DEFAULT_MAX_READ_BYTES;
    this.target = options.path ?? (options.dir === undefined ? undefined : join(options.dir, 'audit.log'));
    this.appender = this.target === undefined
      ? undefined
      : new DurableJsonlAppender(this.target, { flush: this.durable });
    this.lock = this.target === undefined
      ? undefined
      : new FileLock(this.target, { waitMs: 2_000, leaseMs: 10_000 });
    if (this.appender !== undefined) {
      this.appender.repairSync();
      this.restoreState();
    }
  }

  /**
   * 追加一条审计事件。
   * @param entry 待入链事件。
   * @returns 链序号；未配置目标、锁冲突或任何写入失败时为 undefined。
   */
  public record(entry: AuditEvent): number | undefined {
    if (this.target === undefined) return undefined;
    if (this.closed || this.appender === undefined || this.lock === undefined) {
      log.warn('audit.record.closed', { target: this.target });
      return undefined;
    }
    const target = this.target;
    let sequence: number | undefined;
    try {
      const completed = this.lock.withLock((guard) => {
        guard();
        this.appender?.repairSync();
        this.syncState();
        const ts = entry.ts ?? new Date().toISOString();
        const previousSeq = this.seq;
        const previousPrev = this.prev;
        const beforeSize = existsSync(target) ? statSync(target).size : 0;
        const seq = this.seq + 1;
        const prev = this.prev;
        const hash = HashChain.hash(prev, AuditLog.canonicalOf(ts, entry, seq), AuditLog.SEP, this.hmacKey);
        const line = JSON.stringify({
          ts,
          type: entry.type,
          sessionId: entry.sessionId,
          actor: entry.actor,
          detail: entry.detail,
          seq,
          prev,
          hash,
        });
        guard();
        this.appender?.appendSync(line);
        this.seq = seq;
        this.prev = hash;
        try {
          this.writeHead(guard);
        } catch (error) {
          this.seq = previousSeq;
          this.prev = previousPrev;
          this.rollbackAppend(target, beforeSize);
          throw error;
        }
        sequence = seq;
      });
      if (!completed) {
        throw new AttestError(ErrorCode.CONFLICT, '审计日志正被另一个写者占用');
      }
    } catch (error) {
      log.warn('audit.record.failed', { target: this.target, error: ErrorMessage.of(error) });
      return undefined;
    }
    return sequence;
  }

  /** 关闭写入并刷新 sidecar 链头。 */
  public close(): void {
    if (this.closed) return;
    if (this.target === undefined) {
      this.closed = true;
      return;
    }
    if (!existsSync(this.target)) {
      this.closed = true;
      return;
    }
    try {
      this.writeHead();
    } catch (error) {
      log.warn('audit.head.close_failed', { target: this.target, error: ErrorMessage.of(error) });
    }
    this.closed = true;
  }

  /** 读回当前窗口内事件。 */
  public read(): AuditEvent[] {
    const window = this.readWindow();
    if (window.malformed > 0 || window.unterminated) {
      throw new AttestError(
        ErrorCode.STORAGE_CORRUPT,
        `审计日志包含 ${String(window.malformed)} 条不可解析记录或未终结尾行`,
      );
    }
    return window.events;
  }

  /**
   * 校验当前可读取窗口、链字段与 sidecar 尾锚。
   * @returns 完整、不可校验或断裂报告。
   */
  public verify(): AuditChainReport {
    const window = this.readWindow();
    if (window.malformed > 0 || window.unterminated) {
      return {
        ok: false,
        count: window.events.length,
        brokenAt: window.events.length + 1,
        reason: `审计日志包含 ${String(window.malformed)} 条不可解析记录或未终结尾行`,
        ...(window.truncated ? { truncated: true as const } : {}),
      };
    }
    const head = this.inspectHead(window.events);
    if (head.ok === false) return { ...head, count: window.events.length };
    if (window.events.length === 0) {
      if (window.truncated || window.tombstones > 0) {
        return {
          ok: null,
          count: 0,
          reason: '有界窗口未包含完整链段，无法验证完整审计历史',
          ...(window.truncated ? { truncated: true as const } : {}),
        };
      }
      return { ok: true, count: 0 };
    }
    const inspected = AuditChainFieldGuard.inspect(window.events);
    if (inspected.verdict.legacy) {
      return {
        ok: null,
        count: window.events.length,
        reason: '旧格式日志：未启用哈希链，无法校验完整性（非篡改）',
        ...(window.truncated ? { truncated: true as const } : {}),
      };
    }
    if (!inspected.verdict.complete) {
      const problem = inspected.verdict.problems[0]!;
      return {
        ok: false,
        count: window.events.length,
        brokenAt: problem.position,
        reason: problem.detail,
        ...(window.truncated ? { truncated: true as const } : {}),
      };
    }
    const first = inspected.chains[0]!;
    const checked = HashChainSequenceVerifier.verify(window.events, inspected.chains, {
      firstSeq: window.truncated ? first.seq : 1,
      firstPrev: window.truncated ? first.prev : HashChain.GENESIS,
      canonicalOf: (event, seq) => AuditLog.canonicalOf(event.ts ?? '', event, seq),
      sep: AuditLog.SEP,
      hmacKey: this.hmacKey,
    });
    if (!checked.ok) {
      return {
        ok: false,
        count: window.events.length,
        brokenAt: checked.brokenAt,
        reason: checked.reason,
        ...(window.truncated ? { truncated: true as const } : {}),
      };
    }
    const missingHeadReason = head.ok === null ? head.reason : undefined;
    if (window.truncated || missingHeadReason !== undefined) {
      return {
        ok: null,
        count: window.events.length,
        reason: window.truncated
          ? '仅验证了有界尾部窗口，窗口外前缀不可校验'
          : missingHeadReason,
        ...(window.truncated
          ? { truncated: true as const, firstSeq: first.seq }
          : {}),
      };
    }
    return { ok: true, count: window.events.length };
  }

  /** 有界读取窗口。 */
  private readWindow(): AuditWindow {
    if (this.target === undefined || !existsSync(this.target)) {
      return { events: [], truncated: false, malformed: 0, tombstones: 0, unterminated: false };
    }
    const events: AuditEvent[] = [];
    let malformed = 0;
    let tombstones = 0;
    const scanned = JsonlTailScanner.scanEach(this.target, this.maxReadBytes, (raw) => {
      const line = raw.trim();
      if (line === '') return;
      if (DurableJsonlAppender.isTombstone(line)) {
        tombstones += 1;
        return;
      }
      try {
        const parsed: unknown = JSON.parse(line);
        if (!AuditLog.EVENT_SHAPE(parsed)) {
          malformed += 1;
          return;
        }
        events.push(parsed as AuditEvent);
      } catch {
        malformed += 1;
      }
    });
    if (scanned.unterminated) malformed += 1;
    return { events, ...scanned, malformed, tombstones };
  }

  /** 记录/校验 sidecar 链头。 */
  private inspectHead(
    events: readonly AuditEvent[],
  ): { readonly ok: true } | { readonly ok: null; readonly reason: string } | {
    readonly ok: false;
    readonly brokenAt: number;
    readonly reason: string;
  } {
    const target = this.target;
    if (target === undefined) return { ok: true };
    const fileSize = existsSync(target) ? statSync(target).size : 0;
    const state = this.readHeadState();
    if (state.state === 'invalid') {
      return { ok: false, brokenAt: 1, reason: '审计链 sidecar 不可解析或字段非法' };
    }
    if (state.state === 'missing') {
      return events.length === 0
        ? { ok: true }
        : { ok: null, reason: '缺少审计链 sidecar，无法检测尾部删除' };
    }
    const parsed = state;
    if (parsed.size !== fileSize) {
      return {
        ok: false,
        brokenAt: parsed.seq + 1,
        reason: `审计日志大小 ${String(fileSize)} 与 sidecar ${String(parsed.size)} 不一致`,
      };
    }
    if ((parsed.seq === 0) !== (fileSize === 0)) {
      return {
        ok: false,
        brokenAt: Math.max(1, parsed.seq + 1),
        reason: 'sidecar 链序号与文件大小语义不一致',
      };
    }
    const last = events.at(-1);
    if (last !== undefined && (last.seq !== parsed.seq || last.hash !== parsed.prev)) {
      return {
        ok: false,
        brokenAt: last.seq ?? parsed.seq,
        reason: 'sidecar 链头与日志末条不一致',
      };
    }
    return { ok: true };
  }

  /** 写 sidecar 链头；失败必须上抛，不能把不可验证记录报告为成功。 */
  private writeHead(guard?: () => void): void {
    const target = this.target!;
    if (!existsSync(target)) {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, '审计日志目标不存在，拒绝写链头');
    }
    AtomicFileWriter.writeSync(
      `${target}.head.json`,
      JSON.stringify({ seq: this.seq, prev: this.prev, size: statSync(target).size }),
      { durable: this.durable, ...(guard === undefined ? {} : { beforeRenameAttempt: guard }) },
    );
  }

  /** sidecar 失败时回滚本次主日志追加，保持返回 undefined 即未写入。 */
  private rollbackAppend(target: string, size: number): void {
    truncateSync(target, size);
    const fd = openSync(target, 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  /** 锁内从 sidecar 或完整可验证窗口恢复链状态。 */
  private restoreState(): void {
    const target = this.target!;
    if (!existsSync(target)) {
      this.seq = 0;
      this.prev = HashChain.GENESIS;
      return;
    }
    const state = this.readHeadState();
    const size = statSync(target).size;
    if (state.state === 'valid' && state.size === size) {
      this.seq = state.seq;
      this.prev = state.prev;
      return;
    }
    const window = this.readWindow();
    if (window.malformed > 0 || window.unterminated) {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, '审计日志包含不可解析记录或未终结尾行');
    }
    if (window.events.length === 0) {
      this.seq = 0;
      this.prev = HashChain.GENESIS;
      return;
    }
    if (window.truncated) return;
    const inspected = AuditChainFieldGuard.inspect(window.events);
    if (!inspected.verdict.complete) return;
    const checked = HashChainSequenceVerifier.verify(window.events, inspected.chains, {
      firstSeq: 1,
      firstPrev: HashChain.GENESIS,
      canonicalOf: (event, seq) => AuditLog.canonicalOf(event.ts ?? '', event, seq),
      sep: AuditLog.SEP,
      hmacKey: this.hmacKey,
    });
    if (!checked.ok) return;
    const last = inspected.chains.at(-1)!;
    this.seq = last.seq;
    this.prev = last.hash;
  }

  /** 锁内从 sidecar 或完整可验证窗口恢复链状态。 */
  private syncState(): void {
    const target = this.target!;
    if (!existsSync(target)) {
      this.seq = 0;
      this.prev = HashChain.GENESIS;
      return;
    }
    const state = this.readHeadState();
    const size = statSync(target).size;
    if (size > this.maxReadBytes) {
      throw new AttestError(
        ErrorCode.LIMIT_EXCEEDED,
        `审计日志超过有界窗口 ${String(this.maxReadBytes)} 字节，请先轮转再追加`,
      );
    }
    if (state.state === 'valid' && state.size === size) {
      this.seq = state.seq;
      this.prev = state.prev;
      return;
    }
    const window = this.readWindow();
    if (window.malformed > 0 || window.unterminated) {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, '审计日志包含不可解析记录或未终结尾行');
    }
    if (window.events.length === 0) {
      if (window.tombstones > 0) {
        throw new AttestError(ErrorCode.STORAGE_CORRUPT, '审计日志仅剩撕裂标记，拒绝继续写入');
      }
      this.seq = 0;
      this.prev = HashChain.GENESIS;
      return;
    }
    const inspected = AuditChainFieldGuard.inspect(window.events);
    if (!inspected.verdict.complete) {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, '审计日志链字段不完整，拒绝继续写入');
    }
    const checked = HashChainSequenceVerifier.verify(window.events, inspected.chains, {
      firstSeq: 1,
      firstPrev: HashChain.GENESIS,
      canonicalOf: (event, seq) => AuditLog.canonicalOf(event.ts ?? '', event, seq),
      sep: AuditLog.SEP,
      hmacKey: this.hmacKey,
    });
    if (!checked.ok) {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, checked.reason);
    }
    const last = inspected.chains.at(-1)!;
    this.seq = last.seq;
    this.prev = last.hash;
  }

  /** 读取并复核 sidecar 形状。 */
  private readHeadState(): { readonly state: 'missing' } | { readonly state: 'invalid' } | {
    readonly state: 'valid';
    readonly seq: number;
    readonly prev: string;
    readonly size: number;
  } {
    const target = this.target!;
    const headPath = `${target}.head.json`;
    if (!existsSync(headPath)) return { state: 'missing' };
    try {
      const raw: unknown = JSON.parse(readFileSync(headPath, 'utf8'));
      if (!Shape.isObject(raw)) return { state: 'invalid' };
      if (!Shape.isNonNegativeInt(raw['seq']) || !Shape.isString(raw['prev']) || !Shape.isNonNegativeInt(raw['size'])) {
        return { state: 'invalid' };
      }
      if (!AuditLog.HASH.test(raw['prev'])) return { state: 'invalid' };
      return { state: 'valid', seq: raw['seq'], prev: raw['prev'], size: raw['size'] };
    } catch {
      return { state: 'invalid' };
    }
  }

  /** 稳定规范化正文。 */
  private static canonicalOf(ts: string, entry: AuditEvent, seq: number): string {
    return JSON.stringify({
      ts,
      type: entry.type,
      sessionId: entry.sessionId,
      actor: entry.actor,
      detail: entry.detail,
      seq,
    });
  }
}
