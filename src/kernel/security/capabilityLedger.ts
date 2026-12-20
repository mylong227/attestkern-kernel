import type { SourceCapability } from '../../contracts/ports/security/capflow/sourceCapability.ts';
import type { ContentTrustTier } from '../../contracts/ports/security/trustTier.ts';
import { ToolOutputTrust } from '../util/toolOutputTrust.ts';

/**
 * 能力台账（M59 CapFlow）：会话级来源能力集合——CapFlow 的结构化事实源。
 *
 * ## 与 SEC-03 ProvenanceTracker 的关系
 *
 * ProvenanceTracker 记录**字符串片段**（会漏改写/编码、会误报正常引用）；
 * 本台账记录**调用级推导**：只要某信任级的工具成功返回过，对应来源能力即进入集合——
 * 模型对该内容的任何改写/编码/摘要都无法改变「会话已携带该能力」的事实。
 * 粒度粗于完整 CaMeL（无解释器级 per-value 追踪），但结构性不可绕过；两层共存互补
 * （片段层继续提供取证细节，见 ProvenanceTracker 头注）。
 *
 * ## 生命周期
 *
 * 由 Agent 持有（跨回合累积——模型上下文跨回合仍在，来源事实不清零）；
 * `observe` 在工具执行成功后由执行器调用；集合是常量枚举子集（≤4 值），天然有界。
 */
export class CapabilityLedger {
  /** 会话能力集合（枚举子集，天然有界）。 */
  private readonly capSet = new Set<SourceCapability>();

  /**
   * 工具执行成功后回授（按 `ToolOutputTrust` 来源信任级推导能力）。
   *
   * 映射（保守口径）：external / unknown ⇒ `untrusted-external`（未登记工具按不可信，
   * 与注入护栏的 `unknown` 保守阈值同口径；`mcp_` 前缀工具亦落此档）；file / memory ⇒
   * `untrusted-content`；local ⇒ 不授（内核内部语义工具，输出不含外部事实）。
   * @param toolName 工具名。
   * @returns 无返回值。
   */
  public observe(toolName: string): void {
    const tier: ContentTrustTier = ToolOutputTrust.fromToolName(toolName);
    for (const cap of CapabilityLedger.capsOfTier(tier)) {
      this.capSet.add(cap);
    }
  }

  /**
   * 当前来源能力集（只读快照）。
   * @returns 能力枚举数组（无序）。
   */
  public caps(): readonly SourceCapability[] {
    return [...this.capSet];
  }

  /**
   * 注入面回授（M68）：检索供给（M60）注入片段时授予 `injected-untrusted` 能力。
   * 独立于工具执行来源——片段在**本轮工具执行前**就已进入注意力；幂等（集合语义）。
   * @returns 无返回值。
   */
  public observeInjection(): void {
    this.capSet.add('injected-untrusted');
  }

  /**
   * 委托边继承标记（M105）：subagent 派生放行时授予 `inherited-untrusted` 能力
   * （跨代理 provenance 保持——信任标签随委托链保持而非逐代理重置；共享台账 ⇒
   * 整树感染，与 {@link observe} 单调性同向）；幂等（集合语义）。
   * @returns 无返回值。
   */
  public observeInherited(): void {
    this.capSet.add('inherited-untrusted');
  }

  /**
   * 清空能力（显式策略重置入口；执行器不调用）。
   * @returns 无返回值。
   */
  public reset(): void {
    this.capSet.clear();
  }

  /**
   * 信任级 → 来源能力映射（单一真源；保守口径见 {@link observe}）。
   * @param tier 来源信任级。
   * @returns 应授予的能力集。
   */
  private static capsOfTier(tier: ContentTrustTier): readonly SourceCapability[] {
    if (tier === 'external' || tier === 'unknown') {
      return ['untrusted-external'];
    }
    if (tier === 'file' || tier === 'memory') {
      return ['untrusted-content'];
    }
    return [];
  }
}
