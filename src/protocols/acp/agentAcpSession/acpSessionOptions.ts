import type { ApprovalPort } from '../../../contracts/ports/runtime/approval/approvalPort.ts';
import type { EventPort } from "../../../contracts/ports/runtime/eventPort.ts";
import type { UserResponder } from '../../../contracts/ports/runtime/userResponder/userResponder.ts';
import type { AcpAuthIdentity } from "../acpProtocol.ts";

/** 创建会话运行时所需的外部依赖。 */
export interface AcpSessionOptions {
  /** ACP 会话 id（同时作为 Agent 会话 id，保持事件流归属一致）。 */
  readonly sessionId: string;
  /** 工作目录（Client 传入的绝对路径）。 */
  readonly cwd: string;
  /** 事件出口（服务端据此发 session/update）。 */
  readonly events: EventPort;
  /** 审批端口（服务端据此发 session/request_permission）。 */
  readonly approvals: ApprovalPort;
  /**
   * 提问回答端口（可选，2026-11-01）：服务端把 `ask_user` 的单选题映射为
   * request_permission 的 `AcpQuestionUplink` 视图。实现方应把它装配进运行时
   * （`userResponder`），否则提问退化为无人值守占位答案。
   */
  readonly userResponder?: UserResponder | undefined;
  /** Client 声明的能力（透传，供实现方按需降级）。 */
  readonly clientCapabilities?: Readonly<Record<string, unknown>>;
  /** 认证成功后的身份（未认证 / 未启用认证时缺省）。 */
  readonly identity?: AcpAuthIdentity | undefined;
}
