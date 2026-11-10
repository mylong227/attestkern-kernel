import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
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
   * 日志文件字节上限（2026-11-10 内存审计）。
   *
   * 每个回合 `open()` 都会整读并全量重放日志，而写入是纯 append、无轮转：
   * 文件长到几十 MB 时一次 resume 就是数百 MB 的「文本 + 行数组 + 对象」瞬时峰值。
   * 8 MiB 覆盖正常会话（每工具调用约 300 字节 ⇒ 2.8 万次调用），超限 fail-closed
   * 而不是整读后再发现。
   */
  public static readonly MAX_BYTES = 8 * 1024 * 1024;

  private readonly intents = new Map<string, EffectIntent>();
  private readonly results = new Map<string, EffectResult>();
  /** toolCallId → intent（对账 O(1)；旧实现每次 reconcile 全表线性 find）。 */
  private readonly byToolCallId = new Map<string, EffectIntent>();

  private constructor(private readonly path: string) {}

  /**
   * 打开（或创建）效果日志。
   * @param path JSONL 路径。
   * @returns 日志实例（已载入既有条目）。
   * @throws EffectJournalError 既有文件超限/有坏行/重复条目。
   */
  public static open(path: string): EffectJournal {
    const journal = new EffectJournal(path);
    if (!existsSync(path)) return journal;
    const size = statSync(path).size;
    if (size > EffectJournal.MAX_BYTES) {
      throw new EffectJournalError(
        `effect journal too large (${String(size)} > ${String(EffectJournal.MAX_BYTES)}): ${path}`,
      );
    }
    const text = readFileSync(path, 'utf8');
    for (const line of text.split(/\r?\n/u)) {
      if (line.trim() === '') continue;
      let entry: EffectEntry;
      try {
        entry = JSON.parse(line) as EffectEntry;
      } catch {
        throw new EffectJournalError(`malformed effect journal line in ${path}`);
      }
      if (entry.kind === 'intent') journal.registerIntent(entry);
      else if (entry.kind === 'result') journal.registerResult(entry);
      else throw new EffectJournalError(`unknown effect entry kind in ${path}`);
    }
    return journal;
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
  }

  private append(entry: EffectEntry): void {
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
  }
}
