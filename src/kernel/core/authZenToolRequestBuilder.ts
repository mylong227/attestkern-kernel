import type { AuthZenRequest } from '../../contracts/ports/security/authzen/authZenRequest.ts';
import type { ToolCall } from '../../contracts/ports/tool/tool/toolCall.ts';
import { MUTATING_TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { ToolTargets } from './toolTargets.ts';

/** 把内核工具调用投影成 AuthZEN 1.0 四元组；只放安全判定必需字段，不放敏感入参原文。 */
export class AuthZenToolRequestBuilder {
  private constructor() {}

  /** 构造 PEP 请求；同一调用/时钟输出确定性一致。 */
  public static build(call: ToolCall, sessionId: string, nowMs: number = Date.now()): AuthZenRequest {
    const targets = ToolTargets.of(call);
    const mutating = Array.from(MUTATING_TOOL_NAMES).some((toolName) => toolName === call.name);
    return {
      subject: { id: `session:${sessionId}`, roles: [] },
      action: {
        name: call.name,
        attributes: { mutating, irreversible: mutating },
      },
      resource: {
        type: 'tool',
        id: targets[0] ?? call.name,
        attributes: { targetCount: targets.length },
      },
      context: {
        requestId: call.id,
        timestamp: new Date(nowMs).toISOString(),
        attributes: { mutating },
      },
    };
  }
}
