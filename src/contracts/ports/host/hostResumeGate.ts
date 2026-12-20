import type { ToolCall } from '../tool/tool/toolCall.ts';
import type { ResumeCommand } from '../runtime/agent/resumeCommand.ts';
import type { PendingRequest } from '../runtime/agent/pendingRequest.ts';

/**
 * 宿主恢复门禁读取能力端口（阶段3步骤3.4-c3-f）。
 *
 * 协议层（MCP task / MRTR 恢复桥）需要读取当前异步上下文里绑定的工具调用恢复现场，但该现场由
 * kernel 主流程写入、与协议层共享同一 AsyncLocalStorage。本端口由组合根装配（委托同一实例），
 * 协议层只认此契约，读取语义与直接调用一致。
 */
export interface HostResumeGate {
  /** 当前工具的协议续跑现场；普通客户端调用没有该权限。 */
  currentTool(): {
    call: ToolCall;
    sessionId: string;
    resume?: ResumeCommand & Pick<PendingRequest, 'continuation'>;
  } | undefined;
}
