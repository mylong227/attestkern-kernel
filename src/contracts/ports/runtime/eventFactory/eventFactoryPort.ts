import type { SessionEvent } from '../event/sessionEvent.ts';
import type { RunManifest } from '../runManifest.ts';
import type { TodoSnapshotEntry } from './todoSnapshotEntry.ts';
import type { CalibrationUnitsEvidence } from '../../receipts/calibrationUnits/calibrationUnitsEvidence.ts';
import type {
  ImageContent,
  FileAttachment,
  ModelContextSnapshot,
  ModelUsage,
} from '../../model/model.ts';

/**
 * 事件工厂端口（P1 解耦）。
 *
 * 原 `EventFactory`（core）被多个 adapter 直接 import 单例，构成 adapters→core 违规。
 * 抽出端口后，adapter 只依赖此接口（不引 core 类型/实现），实例由组合根
 * （config 层，享有装配特权）注入。core 的 `EventFactory` 实现本接口。
 */
/** 事件工厂端口：统一构造各类会话事件。 */
export interface EventFactoryPort {
  /** 用户事件（可含多模态输入）。 */
  user(
    sessionId: string,
    content: string,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
  ): SessionEvent;
  /** 助手事件（reasoning 可选）。 */
  assistant(sessionId: string, content: string, reasoning?: string): SessionEvent;
  /** 推理事件。 */
  reasoning(sessionId: string, content: string): SessionEvent;
  /** 工具调用事件。 */
  toolCall(
    sessionId: string,
    callId: string,
    name: string,
    args: Record<string, unknown>,
  ): SessionEvent;
  /** 工具结果事件。 */
  toolResult(
    sessionId: string,
    callId: string,
    ok: boolean,
    output?: string,
    error?: string,
  ): SessionEvent;
  /** 系统事件。 */
  system(sessionId: string, content: string): SessionEvent;
  /**
   * 回滚墓碑事件（2026-11-07 审计 P2：实现比端口多出此方法，端口缺声明会让
   * 只依赖端口的消费方无法构造/断言这条审计事件）。
   */
  rollback(sessionId: string, callId: string, ok: boolean, note: string): SessionEvent;
  /** 待办快照事件。 */
  todo(sessionId: string, todos: readonly TodoSnapshotEntry[]): SessionEvent;
  /** 计划态事件。 */
  plan(sessionId: string, plan: unknown): SessionEvent;
  /** 提问事件。 */
  question(sessionId: string, questions: unknown): SessionEvent;
  /** 回合级变更事件。 */
  turnDiff(sessionId: string, diff: string): SessionEvent;
  /**
   * 回合挂起事件（R1 一等 interrupt/resume）：登记全部待裁决项与原因。
   * pendingRequests 元素形状即 `PendingRequest`（contracts/ports/runtime/agent.ts）；
   * 端口内联形状以免 contracts 内部互相引用扩散到实现层。
   */
  turnInterrupted(
    sessionId: string,
    pendingRequests: readonly {
      requestId: string;
      kind: string;
      toolName: string;
      target: string;
      payloadDigest: string;
      createdAtMs: number;
      resumeToken: string;
    }[],
    reason: string,
  ): SessionEvent;
  /** 回合恢复事件（R1）：宿主 resume 命令的审计锚。 */
  turnResumed(
    sessionId: string,
    requestId: string,
    action: string,
    overrideApplied?: Readonly<Record<string, unknown>> | undefined,
  ): SessionEvent;
  /** 模型用量事件。 */
  model(
    sessionId: string,
    usage: ModelUsage,
    modelName?: string,
    context?: ModelContextSnapshot,
  ): SessionEvent;
  /** 会话元数据事件（模型名/运行清单可选）。 */
  sessionMeta(
    sessionId: string,
    workspace: string,
    model?: string,
    manifest?: RunManifest,
  ): SessionEvent;
  /** 校准单元 sidecar 事件（M47）。 */
  calibrationUnits(
    sessionId: string,
    payload: CalibrationUnitsEvidence,
  ): SessionEvent;
}
