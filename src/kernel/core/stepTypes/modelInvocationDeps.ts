import type { ModelPort } from '../../../contracts/ports/model/model.ts';
import type { SandboxPort } from '../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { ToolInputSink } from '../../../contracts/ports/tool/toolInputSink.ts';
import type { TokenEstimatorCalibrator } from '../../../foundation/tokenEstimatorCalibrator.ts';
import type { StepSessionDeps } from './stepSessionDeps.ts';
import type { StepBudgetDeps } from './stepBudgetDeps.ts';

/** 模型调用与流式观察使用的端口。单步运行器只保留直接读取的字段。 */
export interface ModelInvocationDeps extends StepSessionDeps, StepBudgetDeps {
  /** 模型端口（generate / 可选 stream）。 */
  readonly model: ModelPort;
  /**
   * 备用模型（可选，LR-04）：主模型连续 529/5xx 后切到它重试一次。
   * 缺省 undefined = 不切换（保持单模型 fail-closed）；由组合根按配置注入。
   */
  readonly fallbackModel: ModelPort | undefined;
  /** 推理强度（#B6，可选）：透传为模型 reasoning_effort；缺省按模型默认。 */
  readonly reasoningEffort: string | undefined;
  /**
   * 单次响应输出上限（可选，2026-10-20）：透传为 `max_tokens`。
   * 由组合根从 env `ATTESTKERN_MAX_OUTPUT_TOKENS` 解析；缺省不设（端点默认）。
   */
  readonly maxOutputTokens: number | undefined;
  /**
   * 输出截断续写次数上限（LR-02，默认 3）：`finishReason='length'` 时续写，
   * 超过上限仍截断则如实上抛，不无限续写。
   */
  readonly maxOutputRecoveries: number | undefined;
  /**
   * token 估算校准器（CTX-02，可选）：每次模型调用后把「本地估算 vs 端点 promptTokens」
   * 喂给它；压缩器读同一个实例的 factor 修正阈值。缺省 undefined ⇒ 行为不变。
   */
  readonly calibrator: TokenEstimatorCalibrator | undefined;
  /**
   * 工具输入实时观察端口（#B3）：非空且模型支持 stream 时，模型流式生成的工具参数增量
   * 会实时转发到此端口供 UI 渐进渲染。缺失或模型不支持 stream 时退回 generate 路径，行为不变。
   */
  readonly live: ToolInputSink | undefined;
  /**
   * 取消信号（V2，可选）：透传给模型请求（fetch 中断）。
   * 由 TurnRunner/Agent 层的 CancellationToken 派生并注入。
   */
  readonly signal: AbortSignal | undefined;
  /** 沙箱端口。 */
  readonly sandbox: SandboxPort;
}
