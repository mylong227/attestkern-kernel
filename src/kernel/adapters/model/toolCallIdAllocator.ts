/**
 * 模型工具调用 id 合成分配器（M51 模型适配器收敛）。
 *
 * ## 为什么必须单一真源（2026-11-12 审计分区三 P1）
 *
 * 端点漏发 `tool_calls[].id` 时各适配器自行合成，而「每响应重置」的合成方案
 * （`tool-1`、`name#2`、`stream-tool-0`）与**会话级单次授权台账**（按 `dec:<callId>`
 * 签发，重发即 `duplicate authorization` fail-closed 拒绝）直接冲突：第二步再用同工具
 * 必然撞车，模型重试撞同一堵墙直到步数耗尽。OpenAI 通路 2026-11-11 已修（实例级单调
 * 序号），但 Anthropic / Ollama / Gemini / Responses 四条通路仍各持旧方案——「同一修复
 * 只落地一处」的标本。收敛为本类后，五条通路共享同一实例级单调语义。
 *
 * ## 语义
 *
 * - **实例级单调**：分配器随模型适配器实例存续，跨步/跨响应严格递增，绝不复用；
 * - **只管合成**：端点给了 id 一律原样（真 id 才有跨进程回放语义，合成 id 只在本会话内配对）。
 */
export class ToolCallIdAllocator {
  /** 实例级单调序号（下一个合成 id 的编号）。 */
  private next = 0;

  /**
   * 分配下一个合成 id。
   * @param base id 前缀（各适配器命名空间，如 `stream-tool` / `anthropic-tool`）。
   * @returns 形如 `<base>-<n>` 的唯一 id（实例级）。
   */
  public alloc(base: string): string {
    const id = `${base}-${String(this.next)}`;
    this.next += 1;
    return id;
  }
}
