import type { ModelMessage } from '../../contracts/ports/model/model.ts';
import { HarnessTexts } from '../util/harnessTexts.ts';
import { SyntheticUserMessages } from './syntheticUserMessages.ts';

/**
 * 折叠历史的**确定性重建器**（2026-11-03，盘点 BLOCKER 修复：替代 LLM 摘要路径）。
 *
 * ## 为什么换掉模型摘要
 *
 * 盘点（AUDIT §4.2）复现了两条会打穿生产的问题：
 *  1. **压缩后可能产出零条 user 消息**——最近一条是 assistant 且其 user 请求更早被折进
 *     head 时，用户的原始请求连同工具结果一起消失，且无 `degraded` 标记、无游标更新；
 *  2. **摘要是一层未被测试覆盖的 LLM 调用**——MockModel 拿不到文本就产出占位摘要，
 *     契约测试在失败的压缩上照样通过；同一输入两次压缩也可能不同（采样）。
 *
 * 重建不是「再测一遍摘要」，而是**把它换掉**：压缩产物中的折叠段 = 已有摘要种子（游标
 * 前缀复用）+ 任务目标（user 请求原文）+ 关键对话（assistant 文本）+ 确定性工具台账
 * （`CompactionToolLedger`）+ 交接便签。这些部件全部是**纯函数**：同输入逐字节同输出、
 * 不调用模型、不可降级——「可验证」由此做进上下文层（回执链若基于不同的上下文重建，
 * 就不可复核）。
 *
 * ## 与模型摘要的取舍
 *
 * 模型摘要能「改写」（融合、提炼），重建只能「摘录」。摘录的代价是折叠段冗长一些；
 * 收益是零幻觉、零失忆、零调用成本、可回归——对以审计为立身之本的内核，摘录是
 * 唯一可复核的选择。长文本摘录有截断上限，保证产物预算可控。
 */
export class CompactionReconstructor {
  /** 单条 user 请求摘录上限（字符）：任务目标必须完整可见，但防超长请求撑爆预算。 */
  private static readonly USER_REQUEST_CAP = 2_000;
  /** 单条 assistant 文本摘录上限（字符）。 */
  private static readonly ASSISTANT_LINE_CAP = 300;
  /** 最多摘录的 assistant 文本条数（更早的让位给工具台账与最近轮次）。 */
  private static readonly MAX_ASSISTANT_LINES = 20;
  /** 最多摘录的 user 请求条数（多轮任务时保最新，最多 5 条）。 */
  private static readonly MAX_USER_LINES = 5;

  /**
   * 前置摘要种子的字符上限（2026-11-10 内存审计）。
   *
   * 增量重建把「上一代摘要」整段前置，而上一代又包含更早的摘要 ⇒ 每次压缩净增
   * 「新摘录 + 台账」约 10–20K 字符，50 次压缩后摘要达百 KB 级：①每步作为 system
   * 消息随请求发送，把上下文预算吃光；②事件日志留下 N 份越来越大的摘要拷贝（O(N²)）；
   * ③摘要本身超过窗口后回合永久处于超窗状态。
   *
   * 现保留种子的**头**（任务目标通常在最前）与**尾**（最近一代的台账/结论），中间标注省略。
   * 加上本次新摘录（≤2K×5 + 300×20）与台账（≤40 行），单份摘要恒定在 ~20K 字符量级。
   */
  private static readonly MAX_PREVIOUS_CHARS = 12_000;

  /** 种子保留头部的比例（其余留给尾部）。 */
  private static readonly PREVIOUS_HEAD_RATIO = 0.4;

  /**
   * 从折叠段确定性重建摘要文本（同步、纯函数、零模型调用）。
   *
   * 产物结构（Markdown，供模型阅读）：
   * ```
   * 【任务目标】<user 请求原文（截断标注）>
   * 【历史经过】
   * - assistant: <文本摘录>
   * ```
   * 工具台账与交接便签由调用方继续追加（`CompactionToolLedger` / scratchpad）。
   * @param fresh 本次待重建的折叠段（增量模式下只有新增段）。
   * @param previous 已有摘要种子（游标前缀复用；undefined 表示全量重建）。
   * @returns 摘要文本（恒非空——折叠段为空时如实说明）。
   */
  public static rebuild(
    fresh: readonly ModelMessage[],
    previous: string | undefined,
  ): string {
    const sections: string[] = [];
    if (previous !== undefined && previous.trim() !== '') {
      // 种子是**已复核的**前缀摘要（写游标时的产物），原样前置——增量重建 = 旧事实 + 新事实。
      sections.push(
        HarnessTexts.compaction('previousSection', {
          previous: CompactionReconstructor.boundPrevious(previous.trim()),
        }),
      );
    }
    const userLines = CompactionReconstructor.userRequests(fresh);
    if (userLines.length > 0) {
      sections.push(
        HarnessTexts.compaction('goalSection', { goal: userLines.join('\n---\n') }),
      );
    }
    const assistantLines = CompactionReconstructor.assistantExcerpts(fresh);
    if (assistantLines.length > 0) {
      sections.push(
        HarnessTexts.compaction('historySection', { history: assistantLines.join('\n') }),
      );
    }
    if (sections.length === 0) {
      // 折叠段只有 system/tool 等非对话内容：如实说明，不留「模型式」的空泛占位。
      return HarnessTexts.compaction('emptyNote');
    }
    return sections.join('\n\n');
  }

  /**
   * 摘录折叠段的 user 请求（只算**真实用户请求**，保最早一条 + 最新若干条）。
   *
   * 这是「压缩后 user 请求永不消失」判据的落点：即使最近轮的 user 更早被折叠，
   * 用户的原始请求也会出现在重建产物里。
   *
   * 2026-11-08 审计 P1：组装器会把回合 diff、工具附件、回滚说明投影成 `role:'user'`
   * 的**合成消息**（前缀见 {@link SyntheticUserMessages}）。旧实现把它们当真实请求，
   * 一个只有 diff 回灌的折叠段会把真正的任务陈述挤出最后 5 条——压缩后模型再也
   * 看不到「用户到底要什么」。现按共享前缀过滤，并保留**最早一条**真实请求（任务
   * 目标通常在那里）加上最新的若干条（多轮补充约束）。
   * @param fresh 折叠段。
   * @returns 摘录行数组（最多 {@link MAX_USER_LINES} 条）。
   */
  private static userRequests(fresh: readonly ModelMessage[]): string[] {
    const lines: string[] = [];
    for (const message of fresh) {
      if (message.role !== 'user') continue;
      const text = CompactionReconstructor.textContent(message);
      if (text === '') continue;
      if (SyntheticUserMessages.isSynthetic(text)) continue;
      lines.push(CompactionReconstructor.truncate(text, CompactionReconstructor.USER_REQUEST_CAP));
    }
    if (lines.length <= CompactionReconstructor.MAX_USER_LINES) return lines;
    const first = lines[0];
    if (first === undefined) return lines;
    // 最早一条 + 最新 (MAX-1) 条：任务目标与当前约束都不丢。
    return [first, ...lines.slice(-(CompactionReconstructor.MAX_USER_LINES - 1))];
  }

  /**
   * 摘录折叠段的 assistant 文本（不含 tool_calls 载荷；保最新，最多 {@link MAX_ASSISTANT_LINES} 条）。
   * @param fresh 折叠段。
   * @returns 摘录行数组。
   */
  private static assistantExcerpts(fresh: readonly ModelMessage[]): string[] {
    const lines: string[] = [];
    for (const message of fresh) {
      if (message.role !== 'assistant') continue;
      const text = CompactionReconstructor.textContent(message);
      if (text.trim() === '') continue;
      lines.push(
        HarnessTexts.compaction('excerptPrefix', {
          text: CompactionReconstructor.truncate(text, CompactionReconstructor.ASSISTANT_LINE_CAP),
        }),
      );
    }
    return lines.slice(-CompactionReconstructor.MAX_ASSISTANT_LINES);
  }

  /** 文本内容（`ModelMessage.content` 恒为 string；空串即无文本）。 */
  private static textContent(message: ModelMessage): string {
    return message.content;
  }

  /**
   * 收紧前置摘要种子（保头 + 保尾，中间标注省略）。
   * @param previous 上一代摘要。
   * @returns 有界摘要文本。
   */
  private static boundPrevious(previous: string): string {
    if (previous.length <= CompactionReconstructor.MAX_PREVIOUS_CHARS) return previous;
    const headChars = Math.floor(
      CompactionReconstructor.MAX_PREVIOUS_CHARS * CompactionReconstructor.PREVIOUS_HEAD_RATIO,
    );
    const tailChars = CompactionReconstructor.MAX_PREVIOUS_CHARS - headChars;
    const omitted = previous.length - headChars - tailChars;
    return (
      previous.slice(0, headChars) +
      HarnessTexts.compaction('previousTruncated', { count: String(omitted) }) +
      previous.slice(-tailChars)
    );
  }

  /** 截断并标注（超上限时以 `…[截断 N 字]` 结尾，事实可见性优先于完整性）。 */
  private static truncate(text: string, cap: number): string {
    const flat = text.replace(/\s+/g, ' ').trim();
    if (flat.length <= cap) return flat;
    return HarnessTexts.compaction('truncationSuffix', {
      excerpt: flat.slice(0, cap),
      count: String(flat.length - cap),
    });
  }
}
