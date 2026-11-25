import type { EffectClass } from "../effectJournal.ts";

/** 执行前写的意图。 */
export interface EffectIntent {
  readonly effectId: string;
  readonly sessionId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly effectClass: EffectClass;
  /** 幂等键（仅 `idempotent` 类有意义；由工具参数摘要派生）。 */
  readonly idempotencyKey?: string | undefined;
  /** ISO-8601。 */
  readonly at: string;
}
