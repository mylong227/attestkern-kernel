import type { Agent } from '../../composition/agent.ts';
import type { ForkPoint } from '../../../contracts/ports/runtime/agent/forkPoint.ts';
import type { AttestSessionAttachments } from './attestSessionAttachments.ts';
import type { AttestTaskResult } from './attestTaskResult.ts';

/** 任务实例的会话业务组：宿主只描述意图，编号、游标、活动回合绑定、加锁与确认失效由内核负责。 */
export interface AttestKernelSession {
  /** 只读查看会话快照（含待办与挂起请求），不执行新回合。 */
  view(sessionId: string): Promise<Awaited<ReturnType<Agent['sessionView']>>>;
  /** 已提交的完整回合位置，可作为 fork 的分叉点。 */
  forkPoints(sessionId: string): Promise<Awaited<ReturnType<Agent['forkPoints']>>>;
  /** 在指定分叉点只创建历史分支并返回新会话编号；后续执行须单独调用 resume。 */
  fork(sessionId: string, options: { readonly at: ForkPoint }): Promise<Awaited<ReturnType<Agent['forkAt']>>>;
  /** 从会话末尾分叉，并用提示词在新分支上执行一个回合，返回与 runTask 相同的只读结果。 */
  fork(sessionId: string, prompt: string, options?: AttestSessionAttachments): Promise<AttestTaskResult>;
  /** 预判一条补充要求是否与当前话题相关；只判定，不提交。 */
  classify(sessionId: string, text: string): Promise<Awaited<ReturnType<Agent['classifyInterjection']>>>;
  /** 实际发送补充要求，自动绑定该会话当前活动的回合，在步边界注入。 */
  steer(sessionId: string, text: string, options?: AttestSessionAttachments): Promise<Awaited<ReturnType<Agent['steer']>>>;
  /** 两阶段恢复的第一阶段：只读预览。给 paths 预览所选文件的恢复（需 label），否则预览整段回滚。 */
  preview(sessionId: string, options?: { readonly label?: string; readonly paths?: readonly string[] }): Promise<Awaited<ReturnType<Agent['previewRollback']>>>;
  /** 第二阶段：按预览返回的 previewId 确认整段回滚；仍须经原授权门禁，预览过期或现场变化会被拒绝。 */
  restore(sessionId: string, options: { readonly label: string; readonly previewId: string }): Promise<Awaited<ReturnType<Agent['rollback']>>>;
  /** 第二阶段：按预览返回的 previewId 只恢复所选文件、不回卷会话；同样经原授权门禁。 */
  restore(sessionId: string, options: { readonly label: string; readonly previewId: string; readonly paths: readonly string[] }): Promise<Awaited<ReturnType<Agent['restoreFiles']>>>;
}
