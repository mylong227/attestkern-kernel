import type { FailureReflection } from "../failureReflection.ts";

/** 失败反思端口（可注入内存/文件实现）。 */
export interface FailureReflectionPort {
  /**
   * 记录一条失败反思（同工具 + 同目标 + 同退出码 + 同摘要前缀视为重复，不重复写）。
   * @param input 除 id/at 外的反思内容
   * @returns 无返回值
   */
  remember(input: Omit<FailureReflection, 'id' | 'at'>): Promise<void>;

  /**
   * 召回与目标文件重叠的最近失败反思。
   * @param input 目标文件（工作区相对路径）与条数上限
   * @returns 最近的反思（无重叠时为空）
   */
  recall(input: {
    readonly targets: readonly string[];
    readonly limit?: number;
  }): Promise<readonly FailureReflection[]>;
}
