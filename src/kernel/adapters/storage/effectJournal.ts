import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { EffectClass } from '../../../contracts/ports/runtime/effectJournal/effectClass.ts';
import type { EffectEntry } from '../../../contracts/ports/runtime/effectJournal/effectEntry.ts';
import type { EffectIntent } from '../../../contracts/ports/runtime/effectJournal/effectIntent.ts';
import type { EffectReconciliation } from '../../../contracts/ports/runtime/effectJournal/effectReconciliation.ts';
import type { EffectResult } from '../../../contracts/ports/runtime/effectJournal/effectResult.ts';
import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolName } from '../../../contracts/ports/tool/toolNames/toolName.ts';
import { FILE_WRITE_TOOL_NAMES } from '../../../contracts/ports/tool/toolNames.ts';
import { Jcs } from '../../../foundation/jcs.ts';
import type { EffectJournalPort } from '../../../contracts/ports/runtime/effectJournal/effectJournalPort.ts';
import { ToolIntentClassifier } from '../../util/api/intents.ts';
import { JsonlLines } from '../../util/api/lines.ts';
import { DurableJsonlAppender } from '../../util/api/jsonl.ts';
import { FileLock } from '../../util/api/locks.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { log } from '../../util/api/logging.ts';
import { EffectJournalError } from "./effectJournal/effectJournalError.ts";
import { EffectIdFilter } from "./effectJournal/effectIdFilter.ts";
export { EffectJournalError } from "./effectJournal/effectJournalError.ts";

/**
 * append-only 效果日志（JSONL）。
 *
 * 每行一个 `intent` 或 `result`；构造时逐行解析并校验（坏行 fail-closed，不静默跳过）。
 * 保留窗口内同一 `effectId` 只允许一条 intent 与一条 result（写 API 重复即抛错，防双写）。
 *
 * 内存完成对超过上限后，旧 ID 可能被重放写入；result 写路径对淘汰后的 intent 仍强制查盘。
 * 重放侧对**已登记条目的重复行**宽容（跳过 + 结构化告警）：内存去重键有界
 * （`MAX_COMPLETED_ENTRIES`），超长会话里较早的完成对会被淘汰，随后同一 effectId 的
 * 二次 result 会被写进文件；若重放仍按 fatal 处理，会话就永久无法 resume（R4/p13-1）。
 */
export class EffectJournal implements EffectJournalPort {
  private readonly lines = new JsonlLines();
  /** 分类后同步写入首次执行意图。 */
  public begin(call: ToolCall, sessionId: string): string | undefined {
    const effectClass = EffectJournal.effectClassOf(call);
    if (effectClass === 'pure') return undefined;
    const effectId = `${sessionId}:${call.id}`;
    if (this.hasIntent(effectId)) return effectId;
    this.recordIntent({
      effectId,
      sessionId,
      toolCallId: call.id,
      toolName: call.name,
      effectClass,
      ...(effectClass === 'idempotent'
        ? { idempotencyKey: EffectJournal.idempotencyKeyOf(call) }
        : {}),
      at: new Date().toISOString(),
    });
    return effectId;
  }

  /**
   * 单行字节上限（1 MiB；2026-11-10 信息保全改造）。
   *
   * 日志文件本身**不再有总大小上限**（超限拒绝会让长会话无法 resume，等于用稳定性换内存）：
   * 打开时按 64 KiB 分块流式重放，内存只保留「未完成 intent + 最近完成对」。单行 1 MiB
   * 只用于识别损坏文件（正常条目 < 1 KiB），触发即 fail-closed。
   */
  public static readonly MAX_LINE_BYTES = 1024 * 1024;

  /**
   * 内存中保留的「已完成 effect」对数（观测/reconcile 用；更早的仍在磁盘里）。
   * 未完成 intent 永远保留（resume 对账必须看到它们）。
   */
  public static readonly MAX_COMPLETED_ENTRIES = 2048;

  /**
   * 结果摘要的**写侧上限**（字符，2026-12-12 CR R4/p13-1）。
   *
   * 为什么必须设界：`detail` 来自工具/模型的失败文本（stderr、被拒原因……），不设界时
   * 一条 result 行就能超过读侧 1 MiB 单行上限 ⇒ 下次 `open()`（= 每次 resume）抛
   * `EffectJournalError`，会话永久无法恢复，唯一解法是删掉证据文件。
   * 写侧自限是把「读侧上限可达」变成不变式的最小改动：正常条目 ≈ 8 KiB 上限的 1/10。
   */
  public static readonly MAX_DETAIL_CHARS = 8 * 1024;

  /** 效果条目形状（外部 JSON 必须先过守卫再进入内存表）。 */
  private static readonly INTENT_SHAPE = Shape.objectOf({
    kind: Shape.literal('intent'),
    effectId: Shape.matching(/\S/u),
    sessionId: Shape.matching(/\S/u),
    toolCallId: Shape.matching(/\S/u),
    toolName: Shape.matching(/\S/u),
    effectClass: Shape.literal('pure', 'idempotent', 'at_most_once', 'compensable'),
    idempotencyKey: Shape.optional(Shape.matching(/\S/u)),
    at: Shape.matching(/\S/u),
  });
  private static readonly RESULT_SHAPE = Shape.objectOf({
    kind: Shape.literal('result'),
    effectId: Shape.matching(/\S/u),
    ok: Shape.isBoolean,
    at: Shape.matching(/\S/u),
    detail: Shape.optional(Shape.isString),
  });

  private readonly intents = new Map<string, EffectIntent>();
  private readonly results = new Map<string, EffectResult>();
  /** toolCallId → intent（对账 O(1)；旧实现每次 reconcile 全表线性 find）。 */
  private readonly byToolCallId = new Map<string, EffectIntent>();
  /** 已完成 effectId（插入序；超出 `MAX_COMPLETED_ENTRIES` 时淘汰最旧对）。 */
  private readonly completedOrder: string[] = [];
  /** 最近一次本实例确认过的文件字节数；未变化时无需重扫全文件查重。 */
  private observedSize = 0;

  /**
   * @param path JSONL 路径。
   * @param appender 持久追加器（缺省绑定同路径的真实追加器）。
   * @param lock 跨进程租约锁（缺省等待 2s、租约 10s）。
   * @param intentFilter 有界 effectId 过滤器（缺省新实例）。
   */
  public constructor(
    private readonly path: string,
    private readonly appender: DurableJsonlAppender = new DurableJsonlAppender(path),
    private readonly lock: FileLock = new FileLock(path, { waitMs: 2_000, leaseMs: 10_000 }),
    private readonly intentFilter: EffectIdFilter = new EffectIdFilter(),
  ) {}

  /**
   * 持锁修复尾部并流式重放既有条目（重复条目跳过并告警；坏行 fail-closed）。
   * 重放直接落到本实例的有界状态，不另建无界去重集合。
   *
   * @returns 本实例（已载入既有条目与文件大小）。
   * @throws EffectJournalError 日志被锁、坏行、超长行或未知条目。
   */
  public load(): EffectJournal {
    const loaded = this.lock.withLock((guard) => {
      guard();
      this.appender.repairSync();
      if (!existsSync(this.path)) return;
      this.lines.forEach(
        this.path,
        (line) => {
          if (line.trim() === '' || DurableJsonlAppender.isTombstone(line)) return;
          const entry = EffectJournal.parseEntry(line, this.path);
          if (entry.kind === 'intent') {
            if (this.intents.has(entry.effectId)) {
              EffectJournal.warnDuplicate(this.path, entry.effectId, 'intent');
              return;
            }
            this.registerIntent(entry);
          } else {
            if (this.results.has(entry.effectId)) {
              EffectJournal.warnDuplicate(this.path, entry.effectId, 'result');
              return;
            }
            this.registerResult(entry);
          }
        },
        EffectJournal.MAX_LINE_BYTES,
      );
      this.observedSize = existsSync(this.path) ? statSync(this.path).size : 0;
    });
    if (!loaded) throw new EffectJournalError(`effect journal is locked: ${this.path}`);
    return this;
  }

  /**
   * 打开（或创建）效果日志（薄兼容入口，委托给显式实例 {@link EffectJournal.load}）。
   * @param path JSONL 路径。
   * @returns 日志实例（已流式载入既有条目）。
   * @throws EffectJournalError 有坏行/超长行/重复条目。
   */
  public static open(path: string): EffectJournal {
    return new EffectJournal(path).load();
  }

  /**
   * 会话效果日志的默认路径：`<workspace>/.attestkern/effects/<safe-session>.jsonl`。
   * @param workspaceRoot 工作区根。
   * @param sessionId 会话 ID。
   * @returns 绝对路径。
   */
  public static pathFor(workspaceRoot: string, sessionId: string): string {
    const safe = sessionId.replace(/[^a-zA-Z0-9._-]/gu, '_');
    const digest = createHash('sha256').update(sessionId, 'utf8').digest('hex').slice(0, 16);
    const stem = sessionId === safe && safe !== '' ? safe : `${safe.slice(0, 48)}-${digest}`;
    return join(workspaceRoot, '.attestkern', 'effects', `${stem}.jsonl`);
  }

  /**
   * 重放侧的重复条目告警（可机读：`code` + 路径 + effectId）。
   * @param path 日志路径。
   * @param effectId 重复的效果 ID。
   * @param kind 条目种类。
   * @returns 无返回值。
   */
  private static warnDuplicate(path: string, effectId: string, kind: 'intent' | 'result'): void {
    log.warn('effect.journal.duplicate_skipped', {
      code: 'effect.journal.duplicate_skipped',
      path,
      effectId,
      kind,
      note: '内存去重键有界（超长会话淘汰较早完成对）⇒ 磁盘可能留重复行；重放跳过而非判死',
    });
  }

  /**
   * 记录执行前意图。
   * @param intent 意图（effectId 必须唯一）。
   * @returns 无返回值。
   * @throws EffectJournalError effectId 重复。
   */
  public recordIntent(intent: EffectIntent): void {
    if (this.intents.has(intent.effectId)) {
      throw new EffectJournalError(`duplicate effectId: ${intent.effectId}`);
    }
    const entry: EffectEntry = { kind: 'intent', ...intent };
    if (!EffectJournal.INTENT_SHAPE(entry)) {
      throw new EffectJournalError(`invalid effect intent: ${String(intent.effectId)}`);
    }
    this.appendUnique(entry, { verifyDisk: this.intentFilter.mayContain(intent.effectId) });
    this.registerIntent(intent);
  }

  /**
   * 记录执行结果。
   * @param effectId 对应意图。
   * @param ok 是否成功。
   * @param detail 失败摘要（可选）。
   * @returns 无返回值。
   * @throws EffectJournalError 意图不存在/结果重复。
   */
  public recordResult(effectId: string, ok: boolean, detail?: string): void {
    if (this.results.has(effectId)) {
      throw new EffectJournalError(`duplicate effect result: ${effectId}`);
    }
    const result: EffectResult = {
      effectId,
      ok,
      at: new Date().toISOString(),
      ...(detail !== undefined ? { detail: EffectJournal.boundedDetail(detail) } : {}),
    };
    const cachedIntent = this.intents.get(effectId);
    const intent = cachedIntent ?? this.intentOnDisk(effectId);
    if (intent === undefined) {
      throw new EffectJournalError(`result without intent: ${effectId}`);
    }
    this.appendUnique({ kind: 'result', ...result }, { verifyDisk: cachedIntent === undefined });
    if (cachedIntent === undefined) this.registerIntent(intent);
    this.registerResult(result);
  }

  /**
   * 结果摘要写侧设界（超限截断 + 显式标注，不静默丢上下文）。
   * @param detail 原始摘要。
   * @returns 有界摘要（≤ `MAX_DETAIL_CHARS` 字符 + 标注）。
   */
  private static boundedDetail(detail: string): string {
    if (detail.length <= EffectJournal.MAX_DETAIL_CHARS) return detail;
    const head = detail.slice(0, EffectJournal.MAX_DETAIL_CHARS);
    // 半截代理对会让 UTF-8 编码产生替换字符——退一个码元，保证行内容仍是合法文本。
    const safe = /[\uD800-\uDBFF]$/u.test(head) ? head.slice(0, -1) : head;
    const dropped = detail.length - safe.length;
    return `${safe}…[effect-journal:truncated ${String(dropped)} chars]`;
  }

  /**
   * 按 toolCallId 对账。
   * @param toolCallId 工具调用 ID。
   * @returns 对账状态（intent/result 附带）。
   */
  public reconcile(toolCallId: string): EffectReconciliation {
    const intent = this.byToolCallId.get(toolCallId);
    if (intent === undefined) return { state: 'none' };
    const result = this.results.get(intent.effectId);
    if (result !== undefined) return { state: 'completed', intent, result };
    if (intent.effectClass === 'idempotent' && intent.idempotencyKey !== undefined) {
      return { state: 'retry_safe', intent };
    }
    return { state: 'unknown', intent };
  }

  /**
   * 给 resume 对账用的机器可读解释（调用方决定如何呈现）。
   * @param toolCallId 工具调用 ID。
   * @returns 解释码；无 intent 时 undefined。
   */
  public explain(toolCallId: string): string | undefined {
    const { state } = this.reconcile(toolCallId);
    if (state === 'none') return undefined;
    if (state === 'completed') return 'completed-without-result';
    if (state === 'retry_safe') return 'retry-safe-idempotent';
    return 'unknown-side-effect';
  }

  /** 全部条目（只读副本）。 */
  public entries(): readonly EffectEntry[] {
    const out: EffectEntry[] = [];
    for (const intent of this.intents.values()) out.push({ kind: 'intent', ...intent });
    for (const result of this.results.values()) out.push({ kind: 'result', ...result });
    return out;
  }

  /**
   * 是否已有该效果意图（避免同一 callId 重复 begin）。
   * @param effectId 效果 ID。
   * @returns 存在时为 true。
   */
  public hasIntent(effectId: string): boolean {
    return this.intents.has(effectId);
  }

  /**
   * 是否已有该效果结果（避免重复 finish）。
   * @param effectId 效果 ID。
   * @returns 存在时为 true。
   */
  public hasResult(effectId: string): boolean {
    return this.results.has(effectId);
  }

  /**
   * 工具调用的效果类（保守映射）。
   *
   * 落盘写类以 {@link FILE_WRITE_TOOL_NAMES} 为**单一真源**（R4/p13-2）：旧实现硬编码
   * `'edit_file'`，而本仓真实工具名是 `'edit'`（`TOOL_NAMES.edit`）⇒ edit 被误判成
   * `at_most_once`、intent 不带幂等键，崩溃后 reconcile 只能返回 unknown。
   * @param call 工具调用。
   * @returns 效果类。
   */
  public static effectClassOf(call: ToolCall): EffectClass {
    const intent = ToolIntentClassifier.classify(call);
    if (intent.kind === 'read') return 'pure';
    if (FILE_WRITE_TOOL_NAMES.has(call.name as ToolName)) return 'idempotent';
    return 'at_most_once';
  }

  /**
   * 幂等键：JCS(args) 的 SHA-256（仅写类使用）。
   * @param call 工具调用。
   * @returns 64 位十六进制摘要。
   */
  public static idempotencyKeyOf(call: ToolCall): string {
    return createHash('sha256')
      .update(Jcs.serialize(call.arguments), 'utf8')
      .digest('hex');
  }

  private registerIntent(intent: EffectIntent): void {
    this.intents.set(intent.effectId, intent);
    this.intentFilter.add(intent.effectId);
    if (!this.byToolCallId.has(intent.toolCallId)) {
      this.byToolCallId.set(intent.toolCallId, intent);
    }
  }

  private registerResult(result: EffectResult): void {
    this.results.set(result.effectId, result);
    this.completedOrder.push(result.effectId);
    // 已完成对只保留最近 N 条（2026-11-10）：未完成 intent 是 resume 对账必须看到的，
    // 已完成的历史仍完整留在磁盘，内存不随会话工具调用总数增长。
    while (this.completedOrder.length > EffectJournal.MAX_COMPLETED_ENTRIES) {
      const oldest = this.completedOrder.shift();
      // 结构不可达：循环条件保证队列非空，shift 必有值。
      /* v8 ignore next 1 */
      if (oldest === undefined) break;
      const intent = this.intents.get(oldest);
      if (intent !== undefined) {
        this.byToolCallId.delete(intent.toolCallId);
        this.intents.delete(oldest);
      }
      this.results.delete(oldest);
    }
  }

  /** 持锁追加并再次查重，保证跨进程 writer 不会覆盖/双重记账。 */
  private appendUnique(entry: EffectEntry, options: { readonly verifyDisk?: boolean } = {}): void {
    const completed = this.lock.withLock((guard) => {
      guard();
      const sizeNow = existsSync(this.path) ? statSync(this.path).size : 0;
      if (options.verifyDisk === true || sizeNow !== this.observedSize) {
        const duplicate = entry.kind === 'intent'
          ? this.intentOnDisk(entry.effectId) !== undefined
          : this.resultOnDisk(entry.effectId);
        if (duplicate) throw new EffectJournalError(`duplicate effect ${entry.kind}: ${entry.effectId}`);
      }
      guard();
      this.appender.appendSync(JSON.stringify(entry));
      this.observedSize = statSync(this.path).size;
    });
    if (!completed) {
      throw new EffectJournalError(`effect journal is locked: ${this.path}`);
    }
  }

  /** 从磁盘读取指定 intent（调用方已持有锁或读取快照）。 */
  private intentOnDisk(effectId: string): EffectIntent | undefined {
    const entry = this.scanDisk((candidate) => candidate.kind === 'intent' && candidate.effectId === effectId);
    if (entry?.kind !== 'intent') return undefined;
    return {
      effectId: entry.effectId,
      sessionId: entry.sessionId,
      toolCallId: entry.toolCallId,
      toolName: entry.toolName,
      effectClass: entry.effectClass,
      ...(entry.idempotencyKey !== undefined ? { idempotencyKey: entry.idempotencyKey } : {}),
      at: entry.at,
    };
  }

  /** 从磁盘读取指定 result。 */
  private resultOnDisk(effectId: string): boolean {
    return this.scanDisk((entry) => entry.kind === 'result' && entry.effectId === effectId) !== undefined;
  }

  /** 在磁盘上查找第一条匹配条目；坏行仍 fail-closed。 */
  private scanDisk(match: (entry: EffectEntry) => boolean): EffectEntry | undefined {
    if (!existsSync(this.path)) return undefined;
    let found: EffectEntry | undefined;
    this.lines.forEach(this.path, (line) => {
      if (found !== undefined || line.trim() === '' || DurableJsonlAppender.isTombstone(line)) return;
      const entry = EffectJournal.parseEntry(line, this.path);
      if (match(entry)) found = entry;
    }, EffectJournal.MAX_LINE_BYTES);
    return found;
  }

  /** 解析并校验单行效果日志。 */
  private static parseEntry(line: string, path: string): EffectEntry {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new EffectJournalError(`malformed effect journal line in ${path}`);
    }
    if (Shape.isObject(parsed) && typeof parsed['kind'] === 'string' &&
        parsed['kind'] !== 'intent' && parsed['kind'] !== 'result') {
      throw new EffectJournalError(`unknown effect entry kind in ${path}`);
    }
    if (EffectJournal.INTENT_SHAPE(parsed)) return parsed as EffectEntry;
    if (EffectJournal.RESULT_SHAPE(parsed)) return parsed as EffectEntry;
    throw new EffectJournalError(`invalid effect journal entry in ${path}`);
  }
}
