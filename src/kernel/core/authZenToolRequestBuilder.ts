import type { AuthZenRequest } from '../../contracts/ports/security/authzen/authZenRequest.ts';
import type { ToolCall } from '../../contracts/ports/tool/tool/toolCall.ts';
import { MUTATING_TOOL_NAMES, TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { TOOL_TARGET_ARGUMENTS } from '../../contracts/ports/tool/toolTargetArguments.ts';
import { ToolTargets } from './toolTargets.ts';

/** 把内核工具调用投影成 AuthZEN 1.0 四元组；只放安全判定必需字段，不放敏感入参原文。 */
export class AuthZenToolRequestBuilder {
  private constructor() {}

  /** 构造 PEP 请求；同一调用/时钟输出确定性一致。 */
  public static build(call: ToolCall, sessionId: string, nowMs: number = Date.now()): AuthZenRequest {
    // 只允许文件目标与网络源站进入 PDP。命令、代码、任务描述仅供本地审批使用。
    const keys = call.name === TOOL_NAMES.memoryDirectory && call.arguments['command'] === 'rename'
      ? ['old_path', 'new_path']
      : Object.hasOwn(TOOL_TARGET_ARGUMENTS, call.name) ? TOOL_TARGET_ARGUMENTS[call.name]! : [];
    const paths = call.name === TOOL_NAMES.applyPatch || call.name === TOOL_NAMES.patchCandidates
      ? ToolTargets.patchTargetsOf(call) : call.name === TOOL_NAMES.workflowMemory ? ToolTargets.of(call) : keys.flatMap((key) => {
        const value = call.arguments[key];
        if (typeof value !== 'string' || !value) return [];
        if (key === 'url' && URL.canParse(value)) return [new URL(value).origin];
        return ['path', 'output_path', 'old_path', 'new_path'].includes(key) ? [value] : [];
      });
    const targets = [...new Set(paths.length > 0 ? paths : [call.name])].sort();
    const mutating = Array.from(MUTATING_TOOL_NAMES).some((name) => name === call.name);
    return {
      subject: { id: `session:${sessionId}`, roles: [] },
      action: { name: call.name, attributes: { mutating, irreversible: mutating } },
      resource: { type: 'tool', id: targets[0]!, attributes: { targetCount: targets.length, targets } },
      context: { requestId: call.id, timestamp: new Date(nowMs).toISOString(), attributes: { mutating } },
    };
  }
}
