
/**
 * trace → patch 提案器（2026-10-22，P1-4 第二片）。
 *
 * 输入是失败信号（工具结果/测试命令/报错文本），输出是**可复核的补丁计划**：
 * 复现命令、涉及文件、最小修改假设、验证命令。它不改文件、不自动合并——
 * 「自动落补丁」必须另有验证闭环，不能把模型猜测直接写进工作区。
 */
export interface TraceSignal {
  /** 工具名（如 bash / edit / test）。 */
  readonly tool?: string | undefined;
  /** 工具是否成功；false 视为失败信号。 */
  readonly ok?: boolean | undefined;
  /** 工具输出/报错文本。 */
  readonly output?: string | undefined;
  /** 关联文件（若有）。 */
  readonly path?: string | undefined;
  /** 复现/验证命令（若有）。 */
  readonly command?: string | undefined;
}
