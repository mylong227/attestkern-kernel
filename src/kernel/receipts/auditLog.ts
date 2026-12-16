import { closeSync, existsSync, fsyncSync, openSync, readFileSync, statSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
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
import { AuditSegmentManifestStore } from './auditLog/auditSegmentManifestStore.ts';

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
  private readonly segments: AuditSegmentManifestStore | undefined;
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
    this.segments = this.target !== undefined && options.rotation === true
      ? new AuditSegmentManifestStore(this.target, this.durable)
      : undefined;
    if (this.appender !== undefined && this.lock !== undefined) {
      const initialized = this.lock.withLock((guard) => {
        guard();
        this.appender?.repairSync();
        this.segments?.recover((seq, prev) => this.writeHeadState(seq, prev), guard);
        this.restoreState();
      });
      if (!initialized) {
        throw new AttestError(ErrorCode.CONFLICT, '审计日志构造时无法取得恢复锁');
      }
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
        if (this.segments !== undefined && existsSync(target) && statSync(target).size > this.maxReadBytes) {
          this.syncStateForRotation();
          this.rotateLocked(guard);
        }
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

  /** 关闭写入；锁内重读链尾再刷新 sidecar，避免陈旧实例覆盖在写者的链头。 */
  public close(): void {
    if (this.closed) return;
    if (this.target === undefined || this.lock === undefined) {
      this.closed = true;
      return;
    }
    if (!existsSync(this.target)) {
      this.closed = true;
      return;
    }
    try {
      const completed = this.lock.withLock((guard) => {
        guard();
        // 重读到最新链尾：退出者不得用陈旧 seq 覆盖正在写入者。
        // 分段模式下活动文件可能暂时超限，读取链尾时允许大文件而仍保持坏链 fail-closed。
        if (this.segments !== undefined) this.syncStateForRotation();
        else this.syncState();
        this.writeHead(guard);
      });
      if (!completed) log.warn('audit.head.close_conflict', { target: this.target });
    } catch (error) {
      log.warn('audit.head.close_failed', { target: this.target, error: ErrorMessage.of(error) });
    }
    this.closed = true;
  }

  /** 读回当前窗口内事件。 */
  public read(): AuditEvent[] {
    const window = this.readAllWindow();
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
    if (this.segments !== undefined) return this.verifyRotated();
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

  /** 分段模式逐段流式验证：峰值内存只保留当前一个段，不拼接全部历史。 */
  private verifyRotated(): AuditChainReport {
    let manifest: ReturnType<AuditSegmentManifestStore['read']>;
    try {
      manifest = this.segments!.read();
    } catch (error) {
      return { ok: false, count: 0, brokenAt: 1, reason: ErrorMessage.of(error) };
    }
    let firstSeq = 1;
    let firstPrev: string = HashChain.GENESIS;
    let count = 0;
    for (const segment of manifest.segments) {
      if (!existsSync(segment.file)) {
        return { ok: false, count, brokenAt: segment.firstSeq, reason: `审计分段缺失：${segment.file}` };
      }
      const size = statSync(segment.file).size;
      if (size !== segment.size) {
        return { ok: false, count, brokenAt: segment.firstSeq, reason: `审计分段大小不符（疑似篡改/截断）：${segment.file}` };
      }
      const window = this.readWindowOf(segment.file, size);
      const checked = this.verifyWindow(window, segment.firstSeq, segment.firstPrev, count);
      if (checked !== undefined) return checked;
      const inspected = AuditChainFieldGuard.inspect(window.events);
      const last = inspected.chains.at(-1);
      if (last === undefined || last.seq !== segment.lastSeq || last.hash !== segment.lastHash) {
        return { ok: false, count, brokenAt: segment.lastSeq, reason: `审计分段边界不符：${segment.file}` };
      }
      count += window.events.length;
      firstSeq = segment.lastSeq + 1;
      firstPrev = segment.lastHash;
    }
    const activeSize = existsSync(this.target!) ? statSync(this.target!).size : 0;
    const active = activeSize === 0
      ? { events: [], truncated: false, malformed: 0, tombstones: 0, unterminated: false }
      : this.readWindowOf(this.target!, activeSize);
    const activeChecked = this.verifyWindow(active, firstSeq, firstPrev, count);
    if (activeChecked !== undefined) return activeChecked;
    const head = this.inspectHead(active.events);
    if (head.ok === false) return { ...head, count: count + active.events.length };
    if (head.ok === null) return { ok: null, count: count + active.events.length, reason: head.reason };
    return { ok: true, count: count + active.events.length };
  }

  /** 校验单个段窗口的坏行、字段与链连续性；通过返回 undefined。 */
  private verifyWindow(
    window: AuditWindow,
    firstSeq: number,
    firstPrev: string,
    priorCount: number,
  ): AuditChainReport | undefined {
    if (window.malformed > 0 || window.unterminated) {
      return {
        ok: false,
        count: priorCount + window.events.length,
        brokenAt: firstSeq + window.events.length,
        reason: `审计分段包含 ${String(window.malformed)} 条不可解析记录或未终结尾行`,
      };
    }
    if (window.events.length === 0) return undefined;
    const inspected = AuditChainFieldGuard.inspect(window.events);
    if (!inspected.verdict.complete) {
      const problem = inspected.verdict.problems[0]!;
      return { ok: false, count: priorCount, brokenAt: problem.position, reason: problem.detail };
    }
    const checked = HashChainSequenceVerifier.verify(window.events, inspected.chains, {
      firstSeq,
      firstPrev,
      canonicalOf: (event, seq) => AuditLog.canonicalOf(event.ts ?? '', event, seq),
      sep: AuditLog.SEP,
      hmacKey: this.hmacKey,
    });
    return checked.ok
      ? undefined
      : { ok: false, count: priorCount, brokenAt: checked.brokenAt, reason: checked.reason };
  }

  /** 有界读取窗口；maxBytes 可显式覆盖为整文件用于轮转前全链校验。 */
  private readWindow(maxBytes = this.maxReadBytes): AuditWindow {
    if (this.target === undefined || !existsSync(this.target)) {
      return { events: [], truncated: false, malformed: 0, tombstones: 0, unterminated: false };
    }
    return this.readWindowOf(this.target, maxBytes);
  }

  /** 单文件窗口解析（活动文件与已封存段共用）。 */
  private readWindowOf(path: string, maxBytes: number): AuditWindow {
    const events: AuditEvent[] = [];
    let malformed = 0;
    let tombstones = 0;
    const scanned = JsonlTailScanner.scanEach(path, maxBytes, (raw) => {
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

  /** 分段模式下按链序拼接全部已封存段与当前活动窗口。 */
  private readAllWindow(): AuditWindow {
    // 分段模式的活动文件必须整文件读取：尾部截断会把当前段的开头事件漏掉，
    // 造成跨段链在首个活动事件处假断裂。
    const activeSize = this.target !== undefined && existsSync(this.target) ? statSync(this.target).size : 0;
    const active = this.segments === undefined
      ? this.readWindow()
      : activeSize === 0
        ? { events: [], truncated: false, malformed: 0, tombstones: 0, unterminated: false }
        : this.readWindowOf(this.target!, activeSize);
    if (this.segments === undefined) return active;
    const events: AuditEvent[] = [];
    let malformed = active.malformed;
    let tombstones = active.tombstones;
    for (const file of this.segments.sealedFiles()) {
      if (!existsSync(file)) {
        malformed += 1;
        continue;
      }
      const window = this.readWindowOf(file, statSync(file).size);
      events.push(...window.events);
      malformed += window.malformed;
      tombstones += window.tombstones;
    }
    events.push(...active.events);
    return {
      events,
      truncated: active.truncated,
      unterminated: active.unterminated,
      malformed,
      tombstones,
    };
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
    // 单文件不变量：seq=0 ⇔ 空文件。分段模式下活动文件可为空而链延续自清单末段，
    // 此时合法 seq 应恰好等于「末段 lastSeq」，不能套用单文件不变量。
    if (this.segments === undefined) {
      if ((parsed.seq === 0) !== (fileSize === 0)) {
        return {
          ok: false,
          brokenAt: Math.max(1, parsed.seq + 1),
          reason: 'sidecar 链序号与文件大小语义不一致',
        };
      }
    } else if (fileSize === 0) {
      const expectedTail = this.chainStart().seq - 1;
      if (parsed.seq !== expectedTail) {
        return {
          ok: false,
          brokenAt: Math.max(1, expectedTail + 1),
          reason: '空活动文件的 sidecar 链序号与分段清单末段不一致',
        };
      }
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

  /** 构造期容错恢复：坏链/截断时保留现状，不阻断读取。 */
  private restoreState(): void { this.syncFromWindow(false); }

  /** 写入期 fail-closed：坏链/截断/超限一律抛错，拒绝续写。 */
  private syncState(): void { this.syncFromWindow(true); }

  /** 轮转前读取链尾：允许超限，但坏链/截断仍 fail-closed。 */
  private syncStateForRotation(): void { this.syncFromWindow(true, true); }

  /** 锁内封存当前文件并续链；调用后 syncState 从空活动文件恢复链头。 */
  private rotateLocked(guard: () => void): void {
    const store = this.segments!;
    const window = this.readWindow(statSync(this.target!).size);
    if (window.malformed > 0 || window.unterminated || window.events.length === 0) {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, '轮转前审计链不可验证');
    }
    const inspected = AuditChainFieldGuard.inspect(window.events);
    if (!inspected.verdict.complete) {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, '轮转前审计链字段不完整');
    }
    const start = this.chainStart();
    const checked = HashChainSequenceVerifier.verify(window.events, inspected.chains, {
      firstSeq: start.seq,
      firstPrev: start.prev,
      canonicalOf: (event, seq) => AuditLog.canonicalOf(event.ts ?? '', event, seq),
      sep: AuditLog.SEP,
      hmacKey: this.hmacKey,
    });
    if (!checked.ok) throw new AttestError(ErrorCode.STORAGE_CORRUPT, checked.reason);
    const first = window.events[0]!;
    const last = window.events.at(-1)!;
    store.seal(
      first.seq ?? 1, last.seq ?? this.seq, first.prev ?? HashChain.GENESIS,
      last.hash ?? this.prev, statSync(this.target!).size, guard,
    );
    guard();
    writeFileSync(this.target!, '', { flag: 'wx' });
    this.writeHead(guard);
  }

  /** 供分段恢复写入链头（此时目标已为空文件）。 */
  private writeHeadState(seq: number, prev: string): void {
    const target = this.target!;
    if (!existsSync(target)) writeFileSync(target, '', { flag: 'wx' });
    AtomicFileWriter.writeSync(`${target}.head.json`, JSON.stringify({ seq, prev, size: statSync(target).size }), {
      durable: this.durable,
    });
  }

  /**
   * 从 sidecar 或完整可验证窗口恢复链状态的唯一实现。
   * @param strict true=写入期（异常抛错）；false=构造期（异常保留现状）。
   */
  private syncFromWindow(strict: boolean, allowLarge = false): void {
    const target = this.target!;
    if (!existsSync(target)) {
      const start = this.chainStart();
      this.seq = this.segments === undefined ? 0 : start.seq - 1;
      this.prev = start.prev;
      return;
    }
    const state = this.readHeadState();
    const size = statSync(target).size;
    if (strict && !allowLarge && size > this.maxReadBytes) {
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
    const window = this.readWindow(allowLarge ? size : this.maxReadBytes);
    if (window.malformed > 0 || window.unterminated) {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, '审计日志包含不可解析记录或未终结尾行');
    }
    if (window.events.length === 0) {
      if (strict && window.tombstones > 0) {
        throw new AttestError(ErrorCode.STORAGE_CORRUPT, '审计日志仅剩撕裂标记，拒绝继续写入');
      }
      const start = this.chainStart();
      this.seq = this.segments === undefined ? 0 : start.seq - 1;
      this.prev = start.prev;
      return;
    }
    if (!strict && window.truncated) return;
    const inspected = AuditChainFieldGuard.inspect(window.events);
    if (!inspected.verdict.complete) {
      if (strict) throw new AttestError(ErrorCode.STORAGE_CORRUPT, '审计日志链字段不完整，拒绝继续写入');
      return;
    }
    const start = this.chainStart();
    const checked = HashChainSequenceVerifier.verify(window.events, inspected.chains, {
      firstSeq: start.seq,
      firstPrev: start.prev,
      canonicalOf: (event, seq) => AuditLog.canonicalOf(event.ts ?? '', event, seq),
      sep: AuditLog.SEP,
      hmacKey: this.hmacKey,
    });
    if (!checked.ok) {
      if (strict) throw new AttestError(ErrorCode.STORAGE_CORRUPT, checked.reason);
      return;
    }
    const last = inspected.chains.at(-1)!;
    this.seq = last.seq;
    this.prev = last.hash;
  }

  /** 当前活动文件应续接的链起点：分段模式取清单末段锚点，否则创世。 */
  private chainStart(): { readonly seq: number; readonly prev: string } {
    if (this.segments === undefined) return { seq: 1, prev: HashChain.GENESIS };
    try {
      const last = this.segments.read().segments.at(-1);
      return last === undefined
        ? { seq: 1, prev: HashChain.GENESIS }
        : { seq: last.lastSeq + 1, prev: last.lastHash };
    } catch {
      return { seq: 1, prev: HashChain.GENESIS };
    }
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
