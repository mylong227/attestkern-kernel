import { type AbRun } from "../abMetrics.ts";
import type { ModelUsage } from "../../../contracts/ports/model/modelUsage.ts";

/** 单次长任务运行结果（`ok`/`tokens`/`wallMs` 满足 {@link AbRun}，可直接进 AbMetrics）。 */
export interface LongTaskRun extends AbRun {
  /** 模型 CLI 退出码（超时/无法启动时为 null）。 */
  readonly exitCode: number | null;
  /** 是否超时被终止。 */
  readonly timedOut: boolean;
  /** 独立验证命令是否通过。 */
  readonly verifyOk: boolean;
  /** `expectedFiles` 里缺失的文件。 */
  readonly missingFiles: readonly string[];
  /** 本次运行的 transcript 绝对路径。 */
  readonly transcript: string;
  /** 用量拆分（可选）：缓存命中率 = `cachedPromptTokens / promptTokens`；端点没回传缓存时 `cachedPromptTokens` 缺省，即「未知」。 */
  readonly usage?: ModelUsage | undefined;
  /** 结构化停止原因（P3 可观测性，可选）：内核 `AgentResult.stopReason` 透传；缺省未上报。 */
  readonly stopReason?: string | undefined;
}
