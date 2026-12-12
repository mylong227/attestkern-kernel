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
 * - **唯一域 = 进程 × 实例**（R4/p21-1）：授权台账是**会话持久化**的，而合成 id 的
 *   唯一域若只是「适配器实例」，同一会话的第二个实例（路由两条同型 entry、新 runtime
 *   续跑）合成的第一个 id 必与历史撞车。故 id 带进程 id + 每次构造的随机域前缀：
 *   `<base>-<pid36>-<instanceHex>-<n>`，保持字符集合法（字母数字与 `-`）且可读。
 * - **只管合成**：端点给了 id 一律原样（真 id 才有跨进程回放语义，合成 id 只在本会话内配对）。
 */
import { randomBytes } from 'node:crypto';

/** 模型工具调用 id 的合成分配器（实例级单调 + 进程/实例随机域）。 */
export class ToolCallIdAllocator {
  /** 本进程的随机域（模块加载时固定；抗同一会话被第二个 runtime 续跑时的历史撞车）。 */
  private static readonly PROCESS_DOMAIN = randomBytes(4).toString('hex');

  /** 本实例的随机域（同一进程里多实例/多路由 entry 各持一份，互不相交）。 */
  private readonly domain: string;
  /** 实例级单调序号（下一个合成 id 的编号）。 */
  private next = 0;

  /**
   * 构造一个独立分配域（进程域 + 实例随机域）。
   */
  public constructor() {
    this.domain = `${process.pid.toString(36)}-${ToolCallIdAllocator.PROCESS_DOMAIN}-${randomBytes(3).toString('hex')}`;
  }

  /**
   * 分配下一个合成 id。
   * @param base id 前缀（各适配器命名空间，如 `stream-tool` / `anthropic-tool`）。
   * @returns 形如 `<base>-<pid36>-<instanceHex>-<n>` 的唯一 id（实例级单调）。
   */
  public alloc(base: string): string {
    const id = `${base}-${this.domain}-${String(this.next)}`;
    this.next += 1;
    return id;
  }
}
