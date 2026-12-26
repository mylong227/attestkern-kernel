import type { ScratchpadPort } from '../../../../contracts/ports/memory/scratchpad/scratchpadPort.ts';
import type { SpillPort } from '../../../../contracts/ports/memory/spill/spillPort.ts';
import type { TokenEstimatorCalibrator } from "../../../../foundation/tokenEstimatorCalibrator.ts";

/** 上下文压缩选项。 */
export interface CompactionOptions {
  readonly maxTokens: number;
  readonly keepRecent: number;
  /**
   * 模型上下文窗口（token，V2）：提供时压缩阈值 = floor(window × 0.8)，
   * 优先于 maxTokens。
   */
  readonly contextWindowTokens?: number;
  /**
   * 发往模型前施加**确定性无损收缩**（默认 true）。
   * 只裁「确定冗余」（行尾空白 / 3+ 连续空行 / 整段 JSON 缩进），不删字符级事实，
   * 幂等且单调 ⇒ 逐轮输出稳定（不破坏 prompt 前缀缓存）。关闭时逐字节回到旧行为。
   */
  readonly deterministicShrink?: boolean;
  /**
   * token 估算校准器（CTX-02，可选，2026-10-21）：接入后在样本 ≥5 时按
   * `factor = actual/estimated` 修正自动窗口阈值（只影响 `contextWindowTokens` 档，
   * 用户显式 `compactionMaxTokens` 钉死的预算不修正）。缺省 undefined ⇒ 阈值行为不变。
   */
  readonly calibrator?: Pick<TokenEstimatorCalibrator, 'thresholdRatio'> | undefined;
  /**
   * 跨重置便签端口（T3.4 注入点，可选，2026-11-01）：压缩即「上下文重置」——折叠段
   * 生成摘要时把 scratchpad 最新一条交接便签并进摘要（fail-soft，无便签零开销），
   * 使「进行到哪/下一步」的工作记忆跨压缩存活。此前便签只有工具入口、没有自动消费点。
   */
  readonly scratchpad?: ScratchpadPort | undefined;
  /**
   * 外溢端口（2026-11-10 信息保全）：上一代摘要超过内联预算时，**全文写入外溢后端**
   * （`spill_read` 可读回），内联只留定位句柄。为什么不截断：摘要里的任务目标/约束/
   * 结论是用户信息，静默裁掉等于让模型永久失忆；外溢让「上下文有界」与「信息不丢」
   * 同时成立。缺省 undefined ⇒ 不做外溢（宁可摘要长，也不丢字）。
   */
  readonly spill?: SpillPort | undefined;
}
