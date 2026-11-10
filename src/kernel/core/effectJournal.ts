import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
} from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { Jcs } from '../receipts/jcs.ts';
import { ToolIntentPolicy } from '../security/toolIntentPolicy.ts';
import type { ToolCall } from '../../contracts/ports/tool/tool.ts';
import type {
  EffectClass,
  EffectEntry,
  EffectIntent,
  EffectReconciliation,
  EffectResult,
} from '../../contracts/ports/runtime/effectJournal.ts';

/** 效果日志损坏/重复写入（fail-closed）。 */
export class EffectJournalError extends Error {
  public readonly code = 'EFFECT_JOURNAL_INVALID';

  /**
   * @param detail 可读细节。
   */
  public constructor(detail: string) {
    super(detail);
    this.name = 'EffectJournalError';
  }
}

/**
 * append-only 效果日志（JSONL）。
 *
 * 每行一个 `intent` 或 `result`；构造时逐行解析并校验（坏行 fail-closed，不静默跳过）。
 * 同一 `effectId` 只允许一条 intent 与一条 result；重复写入即抛错（防重放/双写）。
 */
export class EffectJournal {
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

  private readonly intents = new Map<string, EffectIntent>();
  private readonly results = new Map<string, EffectResult>();
  /** toolCallId → intent（对账 O(1)；旧实现每次 reconcile 全表线性 find）。 */
  private readonly byToolCallId = new Map<string, EffectIntent>();
  /** 已完成 effectId（插入序；超出 `MAX_COMPLETED_ENTRIES` 时淘汰最旧对）。 */
  private readonly completedOrder: string[] = [];

  private constructor(private readonly path: string) {}

  /**
   * 打开（或创建）效果日志。
   * @param path JSONL 路径。
   * @returns 日志实例（已流式载入既有条目）。
   * @throws EffectJournalError 有坏行/超长行/重复条目。
   */
  public static open(path: string): EffectJournal {
    const journal = new EffectJournal(path);
    if (!existsSync(path)) return journal;
    EffectJournal.replay(path, (line) => {
      if (line.trim() === '') return;
      let entry: EffectEntry;
      try {
        entry = JSON.parse(line) as EffectEntry;
      } catch {
        throw new EffectJournalError(`malformed effect journal line in ${path}`);
      }
      if (entry.kind === 'intent') journal.registerIntent(entry);
      else if (entry.kind === 'result') journal.registerResult(entry);
      else throw new EffectJournalError(`unknown effect entry kind in ${path}`);
    });
    return journal;
  }

  /**
   * 分块流式重放 JSONL（内存上限 = 单行 + 一条 OS 读缓冲）。
   * @param path 日志路径。
   * @param onLine 每行回调（不含行终止符）。
   * @returns 无返回值。
   * @throws EffectJournalError 单行超过 {@link EffectJournal.MAX_LINE_BYTES}。
   */
  private static replay(path: string, onLine: (line: string) => void): void {
    const fd = openSync(path, 'r');
    const buffer = Buffer.alloc(64 * 1024);
    const decoder = new StringDecoder('utf8');
    let carry = '';
    try {
      for (;;) {
        const read = readSync(fd, buffer, 0, buffer.length, null);
        if (read <= 0) break;
        carry += decoder.write(buffer.subarray(0, read));
        let newline = carry.indexOf('\n');
        while (newline >= 0) {
          onLine(carry.slice(0, newline).replace(/\r$/u, ''));
          carry = carry.slice(newline + 1);
          newline = carry.indexOf('\n');
        }
        if (Buffer.byteLength(carry, 'utf8') > EffectJournal.MAX_LINE_BYTES) {
          throw new EffectJournalError(`effect journal line too long in ${path}`);
        }
      }
      carry += decoder.end();
      if (carry !== '') onLine(carry.replace(/\r$/u, ''));
    } finally {
      closeSync(fd);
    }
  }

  /**
   * 会话效果日志的默认路径：`<workspace>/.omniharness/effects/<safe-session>.jsonl`。
   * @param workspaceRoot 工作区根。
   * @param sessionId 会话 ID。
   * @returns 绝对路径。
   */
  public static pathFor(workspaceRoot: string, sessionId: string): string {
    const safe = sessionId.replace(/[^a-zA-Z0-9._-]/gu, '_');
    return join(workspaceRoot, '.omniharness', 'effects', `${safe}.jsonl`);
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
    this.registerIntent(intent);
    this.append({ kind: 'intent', ...intent });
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
    if (!this.intents.has(effectId)) {
      throw new EffectJournalError(`result without intent: ${effectId}`);
    }
    if (this.results.has(effectId)) {
      throw new EffectJournalError(`duplicate effect result: ${effectId}`);
    }
    const result: EffectResult = {
      effectId,
      ok,
      at: new Date().toISOString(),
      ...(detail !== undefined ? { detail } : {}),
    };
    this.registerResult(result);
    this.append({ kind: 'result', ...result });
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
   * @param call 工具调用。
   * @returns 效果类。
   */
  public static effectClassOf(call: ToolCall): EffectClass {
    const intent = ToolIntentPolicy.classify(call);
    if (intent.kind === 'read') return 'pure';
    if (
      call.name === 'write_file' ||
      call.name === 'edit_file' ||
      call.name === 'apply_patch' ||
      call.name === 'patch_candidates'
    ) {
      return 'idempotent';
    }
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
    if (this.intents.has(intent.effectId)) {
      throw new EffectJournalError(`duplicate intent in journal: ${intent.effectId}`);
    }
    this.intents.set(intent.effectId, intent);
    if (!this.byToolCallId.has(intent.toolCallId)) {
      this.byToolCallId.set(intent.toolCallId, intent);
    }
  }

  private registerResult(result: EffectResult): void {
    if (this.results.has(result.effectId)) {
      throw new EffectJournalError(`duplicate result in journal: ${result.effectId}`);
    }
    this.results.set(result.effectId, result);
    this.completedOrder.push(result.effectId);
    // 已完成对只保留最近 N 条（2026-11-10）：未完成 intent 是 resume 对账必须看到的，
    // 已完成的历史仍完整留在磁盘，内存不随会话工具调用总数增长。
    while (this.completedOrder.length > EffectJournal.MAX_COMPLETED_ENTRIES) {
      const oldest = this.completedOrder.shift();
      if (oldest === undefined) break;
      const intent = this.intents.get(oldest);
      if (intent !== undefined) {
        this.byToolCallId.delete(intent.toolCallId);
        this.intents.delete(oldest);
      }
      this.results.delete(oldest);
    }
  }

  private append(entry: EffectEntry): void {
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
  }
}
