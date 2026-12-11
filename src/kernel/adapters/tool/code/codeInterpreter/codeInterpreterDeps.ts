import type { ToolCall } from '../../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolResult } from '../../../../../contracts/ports/tool/tool/toolResult.ts';

/**
 * @beta
 * 代码解释器依赖。
 */
export interface CodeInterpreterDeps {
  /** 程序内 `call(name, args)` 的执行后端（宿主侧，经门禁）。 */
  readonly execute: (call: ToolCall) => Promise<ToolResult>;
  /**
   * 单次执行的**硬超时**（毫秒，缺省 {@link CodeInterpreter.DEFAULT_TIMEOUT_MS}）。
   *
   * 语义（2026-09-26 审计 S3）：到期即 `terminate()` 掉整个 Worker —— 这是**唯一**能中止
   * `while(true){}` 的手段（在主线程里连定时器都跑不起来）。
   */
  readonly timeoutMs?: number | undefined;
}
