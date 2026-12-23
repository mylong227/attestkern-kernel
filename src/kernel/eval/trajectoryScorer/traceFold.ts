import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import { AatHashing } from "../../receipts/api/verification.ts";
import type { Trajectory } from "../trajectoryScorer/trajectory.ts";
import type { TrajectoryCall } from "../trajectoryScorer/trajectoryCall.ts";

/**
 * 确定性轨迹评测器（M101）：审计事件流（唯一事实源）fold 成 run 层轨迹，再按
 * **规则四件套**打分——步数上界 / 工具白名单 / 调用指纹循环检测 / 错误率上界。
 *
 * 口径对齐 2026 业界分层评测共识（LangSmith trajectory-evals / agentevals / Openlayer）：
 * 规则型检查对 100% 轨迹确定性执行（零凭据、零模型调用），LLM-judge 抽样留给宿主
 * （模型中立）。参考轨迹匹配（strict/unordered/subset/superset 组合子）列 R15。
 *
 * fold 是**纯函数**：同事件流恒同轨迹（L1 重放等价的自然推论）；指纹用 JCS 规范化
 * 摘要（与审计链同源），参数键序/空白不敏感。
 */
export class TraceFold {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 把会话事件流 fold 成 run 层轨迹投影。
   *
   * 只消费 `tool_call` / `tool_result` 两类事件的稳定字段（payload 形状不合即跳过——
   * 事件流是追加式事实源，畸形行如实跳过不抛，评测不因单行噪声崩溃）。
   * @param events 会话事件流（按序）。
   * @returns 轨迹投影（calls 有序；result 按 callId 配对回填 ok）。
   */
  public static fold(events: readonly SessionEvent[]): Trajectory {
    const calls: TrajectoryCall[] = [];
    const okByCallId = new Map<string, boolean>();
    for (const event of events) {
      const payload = event.payload as Record<string, unknown> | undefined;
      if (payload === undefined || payload === null) continue;
      if (event.type === 'tool_call') {
        const callId = typeof payload['callId'] === 'string' ? payload['callId'] : undefined;
        const name = typeof payload['name'] === 'string' ? payload['name'] : undefined;
        if (callId === undefined || name === undefined) continue;
        calls.push({
          callId,
          name,
          argsDigest: AatHashing.sha256Jcs(payload['args'] ?? null),
        });
        continue;
      }
      if (event.type === 'tool_result') {
        const callId = typeof payload['callId'] === 'string' ? payload['callId'] : undefined;
        if (callId === undefined) continue;
        okByCallId.set(callId, payload['ok'] === true);
      }
    }
    const enriched = calls.map((call) => {
      const ok = okByCallId.get(call.callId);
      return ok === undefined ? call : { ...call, ok };
    });
    return {
      sessionId: events[0]?.sessionId,
      calls: enriched,
    };
  }
}
