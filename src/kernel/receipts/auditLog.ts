import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { AuditChainReport } from '../../contracts/ports/server/auditChainReport.ts';
import type { AuditEvent } from '../../contracts/ports/server/auditEvent.ts';
import type { AuditLogOptions } from '../../contracts/ports/server/auditLogOptions.ts';
import { AuditChainFieldGuard } from '../observability/auditChainFieldGuard.ts';
import { AtomicFileWriter } from '../util/concurrency/atomicFileWriter.ts';
import { DurableJsonlAppender } from '../util/durableJsonlAppender.ts';
import { ErrorMessage } from '../util/errorMessage.ts';
import { HashChainSequenceVerifier } from '../util/hashChainSequenceVerifier.ts';
import { HashChain } from '../util/hashChain.ts';
import { JsonlTailScanner } from '../util/jsonlTailScanner.ts';
import { log } from '../util/logger.ts';
import { Shape } from '../util/shapeGuard/shape.ts';

/** JSONL 文件审计链：崩溃自愈追加、sidecar 尾锚、分块读取与 fail-closed 复核。 */
export class AuditLog {
  private static readonly SEP = '\u0000';
  private static readonly DEFAULT_MAX_READ_BYTES = 64 * 1024 * 1024;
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
    if (this.appender !== undefined) {
      this.appender.repairSync();
      this.resumeChain();
    }
  }

  /**
   * 追加一条审计事件。
   * @param entry 待入链事件。
   * @returns 链序号；未配置目标或写失败时为 undefined。
   */
  public record(entry: AuditEvent): number | undefined {
    if (this.target === undefined) return undefined;
    if (this.closed || this.appender === undefined) {
      log.warn('audit.record.closed', { target: this.target });
      return undefined;
    }
    const ts = entry.ts ?? new Date().toISOString();
    const seq = this.seq + 1;
    const prev = this.prev;
    let hash: string;
    let line: string;
    try {
      hash = HashChain.hash(prev, AuditLog.canonicalOf(ts, entry, seq), AuditLog.SEP, this.hmacKey);
      line = JSON.stringify({
        ts,
        type: entry.type,
        sessionId: entry.sessionId,
        actor: entry.actor,
        detail: entry.detail,
        seq,
        prev,
        hash,
      });
    } catch (error) {
      log.warn('audit.record.serialize_failed', {
        target: this.target,
        error: ErrorMessage.of(error),
      });
      return undefined;
    }
    try {
      this.appender.appendSync(line);
    } catch (error) {
      log.warn('audit.record.failed', {
        target: this.target,
        error: ErrorMessage.of(error),
      });
      return undefined;
    }
    this.seq = seq;
    this.prev = hash;
    this.writeHead();
    return seq;
  }

  /** 关闭写入并刷新 sidecar 链头。 */
  public close(): void {
    if (this.closed) return;
    this.writeHead();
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
   * 校验当前窗口、链字段与 sidecar 尾锚。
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
      if (window.tombstones > 0) {
        return {
          ok: null,
          count: 0,
          reason: '审计日志仅剩撕裂标记，原始记录已不可校验',
          ...(window.truncated ? { truncated: true as const } : {}),
        };
      }
      return {
        ok: true,
        count: 0,
        ...(window.truncated ? { truncated: true as const } : {}),
      };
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
    if (head.ok === null) {
      return {
        ok: null,
        count: window.events.length,
        reason: head.reason,
        ...(window.truncated ? { truncated: true as const } : {}),
      };
    }
    return {
      ok: true,
      count: window.events.length,
      ...(window.truncated
        ? { truncated: true as const, firstSeq: inspected.chains[0]!.seq }
        : {}),
    };
  }

  /** 有界读取窗口。 */
  private readWindow(): {
    readonly events: AuditEvent[];
    readonly truncated: boolean;
    readonly malformed: number;
    readonly tombstones: number;
    readonly unterminated: boolean;
  } {
    if (this.target === undefined || !existsSync(this.target)) {
      return { events: [], truncated: false, malformed: 0, tombstones: 0, unterminated: false };
    }
    const scanned = JsonlTailScanner.scan(this.target, this.maxReadBytes);
    const events: AuditEvent[] = [];
    let malformed = scanned.unterminated ? 1 : 0;
    let tombstones = 0;
    for (const raw of scanned.lines) {
      const line = raw.trim();
      if (line === '') continue;
      if (DurableJsonlAppender.isTombstone(line)) {
        tombstones += 1;
        continue;
      }
      try {
        const parsed: unknown = JSON.parse(line);
        if (!AuditLog.EVENT_SHAPE(parsed)) {
          malformed += 1;
          continue;
        }
        events.push(parsed as AuditEvent);
      } catch {
        malformed += 1;
      }
    }
    return { events, truncated: scanned.truncated, malformed, tombstones, unterminated: scanned.unterminated };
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

  /** 写 sidecar 链头。 */
  private writeHead(): void {
    const target = this.target;
    if (target === undefined || !existsSync(target)) return;
    try {
      const size = statSync(target).size;
      const headPath = `${target}.head.json`;
      if (existsSync(headPath) && !statSync(headPath).isFile()) {
        throw new AttestError(ErrorCode.STORAGE_CORRUPT, '审计链 sidecar 不是普通文件');
      }
      AtomicFileWriter.writeSync(
        headPath,
        JSON.stringify({ seq: this.seq, prev: this.prev, size }),
        { durable: this.durable },
      );
    } catch (error) {
      log.debug('audit.head.write_failed', { error: ErrorMessage.of(error) });
    }
  }

  /** 尝试从 sidecar 恢复。 */
  private tryResumeFromHead(): boolean {
    const target = this.target;
    if (target === undefined) return false;
    const state = this.readHeadState();
    if (state.state !== 'valid' || !existsSync(target) || state.size !== statSync(target).size) return false;
    const head = state;
    this.seq = head.seq;
    this.prev = head.prev;
    return true;
  }

  /** 读取并复核 sidecar 形状与当前文件大小。 */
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
      if (!/^[a-f0-9]{64}$/u.test(raw['prev'])) return { state: 'invalid' };
      return { state: 'valid', seq: raw['seq'], prev: raw['prev'], size: raw['size'] };
    } catch {
      return { state: 'invalid' };
    }
  }

  /** 从日志尾部恢复链状态。 */
  private resumeChain(): void {
    if (this.tryResumeFromHead()) return;
    const last = this.read().at(-1);
    if (typeof last?.seq === 'number' && typeof last.hash === 'string') {
      this.seq = last.seq;
      this.prev = last.hash;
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
