/**
 * 失败自纠建议端口（R32，PLAN-2026-11-M 快准收敛轮）。
 *
 * 工具失败（ENOENT 族）时把工作区近似路径候选注入失败文案——把「盲猜重试 N 步」
 * 压成「一次命中或一次改道」。实现方必须确定性（同输入同输出）且有界（遍历上限）。
 * 挂接点在 StepToolExecutor 的结果记录前（JS/native 两条路径统一增强，保持原生逐字节对等）。
 */
export interface PathSuggestionPort {
  /**
   * 给 ENOENT 族失败文案追加近似候选。
   * @param error 原始失败文案。
   * @param workspaceRoot 工作区根。
   * @param missingPath 模型给的相对路径。
   * @param kind 目标类型（file=找文件，dir=找目录）。
   * @returns 追加候选后的文案（无候选时原样返回）。
   */
  annotate(error: string, workspaceRoot: string, missingPath: string, kind: 'file' | 'dir'): string;
}
