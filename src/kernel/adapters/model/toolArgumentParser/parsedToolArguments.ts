import type { ToolErrorCode } from '../../../../contracts/ports/tool/tool/toolResult/toolErrorCode.ts';

/**
 * 工具参数解析产物。
 *
 * R4/p03-3：`errorCode` 让解析失败**可机读**（`invalid-arguments` 此前是值表里的死值：
 * 契约声称 6 类失败全覆盖，实际只有中文串）。字段可选 ⇒ 旧调用点零变更；执行器在
 * `ToolCall.parseError` 存在时以同一契约常量落 `tool_result.errorCode`（解析器是分类的
 * 来源，执行器只是搬运，避免 core 反向依赖 adapters）。
 */
export interface ParsedToolArguments {
  /** 解析出的参数对象（失败时为空对象）。 */
  readonly arguments: Record<string, unknown>;
  /** 是否经过确定性修复（补围栏/逗号/括号）。 */
  readonly repaired?: boolean | undefined;
  /** 不可修复时的模型可见原因（交给 `ToolCall.parseError`）。 */
  readonly error?: string | undefined;
  /** 不可修复时的机读失败码（恒为 `invalid-arguments`）。 */
  readonly errorCode?: ToolErrorCode | undefined;
}
