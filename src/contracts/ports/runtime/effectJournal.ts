/**
 * 效果日志（Effect Journal）契约：记录「有副作用的工具调用是否发生过」。
 *
 * 解决的问题：`tool_call` 已落盘、`tool_result` 未落盘时进程崩溃，resume 只能看到
 * 「调用过、结果未知」。对 `write`/`shell`/`git` 这类不可幂等副作用，重跑可能双写。
 * 效果日志在执行前写 intent、执行后写 result；resume 据此区分：
 *  - `completed`：有结果（即使事件缺失，也不该重跑）；
 *  - `retry_safe`：幂等类 + 幂等键，可安全重试；
 *  - `unknown`：有 intent 无 result 且不可幂等，必须人工/工具核对后再决定；
 *  - `none`：没有 intent（旧存档/纯读调用）。
 */

/** 副作用的可重试性分类。 */
export type EffectClass = 'pure' | 'idempotent' | 'at_most_once' | 'compensable';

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

/** 执行后写的结果。 */
export interface EffectResult {
  readonly effectId: string;
  readonly ok: boolean;
  readonly at: string;
  /** 失败摘要（成功时省略）。 */
  readonly detail?: string | undefined;
}

/** 一行效果日志。 */
export type EffectEntry =
  | ({ readonly kind: 'intent' } & EffectIntent)
  | ({ readonly kind: 'result' } & EffectResult);

/** 悬空调用的对账状态。 */
export type EffectState = 'none' | 'completed' | 'retry_safe' | 'unknown';

/** 对账结果。 */
export interface EffectReconciliation {
  readonly state: EffectState;
  readonly intent?: EffectIntent | undefined;
  readonly result?: EffectResult | undefined;
}
