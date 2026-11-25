import { type SpillPolicyOptions } from "../spillPolicy.ts";

/**
 * @beta
 * 外溢器选项。
 */
export interface SpillerOptions extends SpillPolicyOptions {
  /** 豁免工具名：其输出不外溢（spill_read 读回时若再被截断，模型将永远取不回全文）。 */
  readonly exemptTools?: readonly string[];
  /**
   * 按工具的覆盖策略（可选）。
   *
   * 为什么需要：`read_file` 返回的是模型要改的代码，16 KiB 就外溢、只给 2 KiB 预览会把
   * 一个 30 KiB 文件压成约 50 行；`shell/grep` 的长输出则更适合「错误优先 + 小预览」。
   * 未列出的工具沿用全局策略（逐字旧行为）。
   */
  readonly toolPolicies?: Readonly<Record<string, SpillPolicyOptions>> | undefined;
}
