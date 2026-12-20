import type { PendingRequest } from '../runtime/agent/pendingRequest.ts';
import type { ResumeCommand } from '../runtime/agent/resumeCommand.ts';

/**
 * 宿主挂起请求构造能力端口（阶段3步骤3.4-c3-f）。
 *
 * `PendingRequestFactory` 做摘要（SHA256）、随机令牌与时间快照，协议层（MCP task/MRTR 恢复桥）
 * 需要构造挂起项与校验恢复命令，但不得直连 kernel 实现。本端口由组合根装配，协议层只认此契约。
 */
export interface HostPendingRequests {
  /** 稳定入参摘要（SHA256 hex）。 */
  digestOf(args: Record<string, unknown> | undefined): string;
  /** 生成随机恢复令牌。 */
  newResumeToken(): string;
  /** 构造挂起项。 */
  approval(input: {
    readonly requestId: string;
    readonly toolName: string;
    readonly target: string;
    readonly args: Record<string, unknown> | undefined;
    readonly kind?: PendingRequest['kind'];
    readonly continuation?: Readonly<Record<string, unknown>>;
  }): PendingRequest;
  /** 校验令牌与动作参数（不符抛契约错误）。 */
  assertResumeMatches(pending: Pick<PendingRequest, 'requestId' | 'resumeToken'> & Partial<Pick<PendingRequest, 'kind'>>, command: ResumeCommand): void;
}
