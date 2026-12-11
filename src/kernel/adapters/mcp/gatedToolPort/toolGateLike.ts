import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';

/**
 * 门禁的最窄结构契约（= `ToolGate.gate` 的形状）。
 *
 * 为什么不直接 import `src/kernel/core/toolGate`：架构门禁禁止 adapters→core 依赖
 * （`scripts/architectureGate.mjs` §2，白名单为空 = 新增即红）。适配器只需要「能裁决一次调用」
 * 这一条能力，按结构类型声明即可满足依赖倒置——宿主（CLI）传真实 `ToolGate`，适配器不反向依赖核心实现。
 */
export interface ToolGateLike {
  /**
   * 门禁裁决一次工具调用。
   * @param call 工具调用
   * @param sessionId 会话 id（规则可据此裁决）
   * @returns 拒绝时的 ToolResult；放行时 undefined
   */
  gate(call: ToolCall, sessionId: string): Promise<ToolResult | undefined>;
}
