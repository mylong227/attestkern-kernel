import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import type { ResumeCommand } from '../../contracts/ports/runtime/agent/resumeCommand.ts';
import type { TaskInput } from '../../contracts/ports/runtime/agent/taskInput.ts';
import type { AttestKernelCapabilities } from './attestKernelTypes/attestKernelCapabilities.ts';
import type { AttestKernelCloseOptions } from './attestKernelTypes/attestKernelCloseOptions.ts';

/** 从 AttestKernel.create('模型') 推导，无需额外导入。 */
export interface AttestKernelTasks {
  /** 新建任务。指定已有会话会返回 CONFLICT。 */
  runTask(prompt: string, options?: Omit<TaskInput, 'prompt'> & { readonly sessionId?: string }): Promise<AgentResult>;
  /** 只续接已存在的会话。 */
  resume(sessionId: string, prompt: string, options?: Omit<TaskInput, 'prompt'>): Promise<AgentResult>;
  /** 提交与当前挂起请求匹配的决策。 */
  resumeSuspended(sessionId: string, commands: readonly ResumeCommand[]): Promise<AgentResult>;
  /** 只取消指定会话当前的执行。 */
  cancel(sessionId: string, options?: { readonly reason?: 'user' | 'timeout' | 'shutdown' }): void;
  /** 查询当前配置与就绪状态，不请求模型。 */
  capabilities(): AttestKernelCapabilities;
  /** 首次调用决定关闭策略，后续调用共享同一个结果。 */
  close(options?: AttestKernelCloseOptions): Promise<void>;
}
