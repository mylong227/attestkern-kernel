import type { AttestTaskResult } from './attestKernelTypes/attestTaskResult.ts';
import type { AttestEventPage } from './attestKernelTypes/attestEventPage.ts';
import type { AttestKernelSession } from './attestKernelTypes/attestKernelSession.ts';
import type { ResumeCommand } from '../../contracts/ports/runtime/agent/resumeCommand.ts';
import type { TaskInput } from '../../contracts/ports/runtime/agent/taskInput.ts';
import type { AttestKernelCapabilities } from './attestKernelTypes/attestKernelCapabilities.ts';
import type { AttestKernelCloseOptions } from './attestKernelTypes/attestKernelCloseOptions.ts';

/** 从 AttestKernel.create('模型') 推导，无需额外导入。 */
export interface AttestKernelTasks {
  /** 新建任务。指定已有会话会返回 CONFLICT。 */
  runTask(prompt: string, options?: Omit<TaskInput, 'prompt'> & { readonly sessionId?: string }): Promise<AttestTaskResult>;
  /** 只读 afterSeq 之后的已提交事件，不打开新回合。 */
  resume(sessionId: string, cursor: { readonly afterSeq: number; readonly limit?: number }): Promise<AttestEventPage>;
  /** 只续接已存在的会话。 */
  resume(sessionId: string, prompt: string, options?: Omit<TaskInput, 'prompt'>): Promise<AttestTaskResult>;
  /** 提交与当前挂起请求匹配的决策。 */
  resumeSuspended(sessionId: string, commands: readonly ResumeCommand[]): Promise<AttestTaskResult>;
  /** 只取消指定会话当前的执行。 */
  cancel(sessionId: string, options?: { readonly reason?: 'user' | 'timeout' | 'shutdown' }): void;
  /** 查询当前配置与就绪状态，不请求模型。 */
  capabilities(): AttestKernelCapabilities;
  /** 首次调用决定关闭策略，后续调用共享同一个结果。 */
  close(options?: AttestKernelCloseOptions): Promise<void>;
  /** 会话业务组：查看历史、分叉、补充要求与两阶段恢复。生命周期从属于本实例，关闭后各操作报 NOT_READY。 */
  readonly session: AttestKernelSession;
}
