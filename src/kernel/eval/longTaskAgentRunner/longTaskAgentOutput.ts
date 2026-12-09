import type { ModelUsage } from "../../../contracts/ports/model/modelUsage.ts";

/** 一次 agent 运行的输出（调用方适配任意 runner：内核 Agent / 外部 CLI）。 */
export interface LongTaskAgentOutput {
  /** 进程/回合退出码（0 = 正常收尾；超时可为 null）。 */
  readonly exitCode: number | null;
  /** 是否超时中断。 */
  readonly timedOut: boolean;
  /** token 用量（未上报时 0）。 */
  readonly tokens: number;
  /** 墙钟毫秒。 */
  readonly wallMs: number;
  /** transcript 文本（报告用；调用方负责脱敏）。 */
  readonly transcript: string;
  /** 步数（可选）。 */
  readonly steps?: number | undefined;
  /** 用量拆分（可选）：逐次调用的 prompt / completion 累加；缓存命中只在端点回传时带 `cachedPromptTokens`（缺值即未知，不记 0）。 */
  readonly usage?: ModelUsage | undefined;
  /** 结构化停止原因（P3 可观测性，可选）：内核 `AgentResult.stopReason` 透传；缺省未上报。 */
  readonly stopReason?: string | undefined;
}
