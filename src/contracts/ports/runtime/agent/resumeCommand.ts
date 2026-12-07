/** 宿主注入的一条恢复命令（R1）。 */
import type { ResumeAction } from './resumeAction.ts';

export interface ResumeCommand {
  /** 目标挂起请求 id。 */
  readonly requestId: string;
  /** 恢复动作。 */
  readonly action: ResumeAction;
  /**
   * `action:'override'` 时必填：以这组参数构造**新工具调用**走完整门禁链执行
   * （原调用按 deny 落账，不留旁路）；其余动作必须缺省。
   */
  readonly overrideArgs?: Readonly<Record<string, unknown>> | undefined;
  /** 挂起事件下发的令牌（原样带回；不符即拒绝恢复）。 */
  readonly resumeToken: string;
}
