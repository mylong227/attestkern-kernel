import type { SessionScopedState } from '../session/sessionScopedState.ts';
import type { SessionRecorder } from '../sessionRecorder.ts';

/** 模型和上下文共用同一份会话记录与请求指纹状态。 */
export interface StepSessionDeps {
  /** 会话事件记录器（本步的输入投影与输出落盘都经它）。 */
  readonly recorder: SessionRecorder;
  /** 会话 id（透传给门禁与工具上下文）。 */
  readonly sessionId: string;
  /**
   * 会话级跨回合状态（M92/M93）：由 Agent 的 `SessionStateStore` 按 sessionId 提供。
   * 缺省（直接构造 StepRunner 的测试装配）⇒ 本实例自建，行为等价于单回合。
   */
  readonly sessionState: SessionScopedState | undefined;
}
