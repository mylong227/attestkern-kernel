import { ErrorCode, OmniError } from '../../../contracts/errors/omniError.ts';
import type { ResumeCommand } from '../../../contracts/ports/runtime/agent.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event.ts';
import { InterruptedToolCalls } from '../interruptedToolCalls.ts';
import { PendingRequestFactory } from '../pendingRequestFactory.ts';

/**
 * 挂起回合恢复的校验与登记协作者（R1；从 Agent 抽出——上帝类棘轮下 `resumeSuspended`
 * 的校验/登记职责与主循环无耦合，纯函数段收进静态类）。
 *
 * 职责单一：命令对最近 `turn_interrupted` 挂起项的全量校验（requestId 存在 /
 * resumeToken 匹配 / override 形状）+ **原子登记**（先全部校验再一次性入队，
 * 校验失败不会留下半套待落命令）。确定性落账由 `ResumeCommandResolver`
 * 在回合开场（AgentTurnSetup）执行——本类只负责「恢复入口」这道闸。
 */
export class AgentResumeGate {
  // 纯静态类：禁止实例化。
  /* v8 ignore next */
  private constructor() {}

  /** 待落流的恢复命令（continueSession 开场时按序消费并落 turn_resumed 事件）。 */
  private static readonly queue: ResumeCommand[] = [];

  /**
   * 校验并登记恢复命令（原子性：任一命令非法即整体拒绝，不产生中间态）。
   * @param eventsOf 会话事件读取（恢复入口先对最近挂起项做命令校验）。
   * @param sessionId 挂起会话 id。
   * @param commands 宿主提交的恢复命令列表。
   * @returns 无返回值（命令进入待落队列，由 {@link drain} 消费）。
   * @throws OmniError(RESUME_INVALID) requestId 无对应挂起项 / token 不符 / override 形状非法。
   */
  public static async admit(
    eventsOf: (sessionId: string) => Promise<readonly SessionEvent[]>,
    sessionId: string,
    commands: readonly ResumeCommand[],
  ): Promise<void> {
    const events = await eventsOf(sessionId);
    const suspended = InterruptedToolCalls.suspendedRequestsOf(events);
    const byId = new Map<string, { requestId: string; resumeToken: string; payloadDigest: string }>(
      suspended.map((entry) => [entry.requestId, entry]),
    );
    // 命令先全部校验，再一次性登记——校验失败不会留下半套待落命令。
    for (const command of commands) {
      const pending = byId.get(command.requestId);
      if (pending === undefined) {
        throw new OmniError(ErrorCode.RESUME_INVALID, `requestId 无对应挂起项：${command.requestId}`);
      }
      PendingRequestFactory.assertResumeMatches(
        // 仅校验用：从事件 payload 还原的窄形状已含 token；digest 由 Resolver 做现场复核。
        {
          requestId: pending.requestId,
          kind: 'approval',
          toolName: '',
          target: '',
          payloadDigest: pending.payloadDigest,
          createdAtMs: 0,
          resumeToken: pending.resumeToken,
        },
        command,
      );
    }
    for (const command of commands) {
      AgentResumeGate.queue.push(command);
    }
  }

  /** 取走全部待落命令（continueSession 开场调用；空时 undefined 零行为）。 */
  public static drain(): readonly ResumeCommand[] | undefined {
    return AgentResumeGate.queue.length > 0
      ? AgentResumeGate.queue.splice(0, AgentResumeGate.queue.length)
      : undefined;
  }
}
