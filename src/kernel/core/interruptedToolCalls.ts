import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import { HarnessTexts } from '../util/harnessTexts.ts';
import type { InterruptedToolCall } from "./interruptedToolCalls/interruptedToolCall.ts";
import { ToolCallPairs } from './toolCallPairs.ts';
export type { InterruptedToolCall } from "./interruptedToolCalls/interruptedToolCall.ts";

/**
 * 悬空工具调用的对账（2026-10-21）。
 *
 * 场景：`StepToolExecutor` 先落 `tool_call` 事件、执行完才落配对的 `tool_result`。
 * 进程在两者之间崩溃/被杀时，日志里会留下一条**没有结果的工具调用**。
 * resume/fork 时若把它当普通历史投影，`ToolRoundSanitizer` 会把未响应的
 * `tool_calls` 静默剔除 —— 模型完全不知道「上次有个写操作可能执行了一半」，
 * 于是重跑同一个有副作用的调用。
 *
 * 因此 resume/fork 在追加新用户消息之前，必须为每条悬空调用补一条 `ok:false`
 * 的结果事件，把「执行状态未知」如实告诉模型。
 */
export class InterruptedToolCalls {
  /** 补录结果时给模型看的原因（要求模型先核对，不要盲目重试）。 */
  public static get MESSAGE(): string {
    return HarnessTexts.runtime('interruptedToolMessage');
  }

  /**
   * 把所有悬空调用补录为 `ok:false` 的「状态未知」结果（resume/fork 在追加新消息前调用）。
   * @param recorder 只需 `toolResult` 的窄接口（避免 core 内部类型环）。
   * @param events 完整历史事件。
   * @param explain 可选的 effect journal 解释器（返回 completed-without-result /
   *   retry-safe-idempotent / unknown-side-effect；缺省用通用「状态未知」文案）。
   * @returns 补录条数。
   */
  public static recordInto(
    recorder: {
      toolResult: (callId: string, ok: boolean, output?: string, error?: string) => unknown;
    },
    events: readonly SessionEvent[],
    explain?: ((call: InterruptedToolCall) => string | undefined) | undefined,
  ): number {
    const pending = InterruptedToolCalls.pendingOf(events);
    for (const call of pending) {
      const effect = explain?.(call);
      const suffix =
        effect === undefined
          ? HarnessTexts.runtime('interruptedToolSuffix', { tool: call.name })
          : ` [effect: ${effect}]`;
      recorder.toolResult(
        call.callId,
        false,
        undefined,
        `${InterruptedToolCalls.MESSAGE}${suffix}`,
      );
    }
    return pending.length;
  }

  /**
   * 找出事件流中所有没有配对 `tool_result` 的 `tool_call`。
   *
   * 2026-11-08 审计 P2：配对索引改由 {@link ToolCallPairs} 统一提供（此前是四处手写副本之一）。
   * 本方法保留自己的语义——空 callId 不是可回写的配对键（不补录）、名字缺省 `'?'`、
   * 结果按调用首次出现顺序输出。`rollback` 墓碑不是 `tool_result`，故不会把悬空调用误判成已完成。
   * @param events 完整历史事件（按时间顺序）。
   * @returns 悬空调用（按出现顺序、callId 去重）。
   */
  public static pendingOf(events: readonly SessionEvent[]): InterruptedToolCall[] {
    return ToolCallPairs.of(events)
      .pending()
      .map((call) => ({ callId: call.callId, name: call.name ?? '?' }));
  }
}
