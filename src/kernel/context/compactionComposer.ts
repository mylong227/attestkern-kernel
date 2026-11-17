import type { ModelMessage } from '../../contracts/ports/model/model.ts';
import { ToolRoundSanitizer } from '../util/toolRoundSanitizer.ts';
import { log } from '../util/logger.ts';
import { HarnessTexts } from '../util/harnessTexts.ts';
import type { TokenEstimator } from './tokenEstimator.ts';
import { HeadTailTrimmer } from './headTailTrimmer.ts';

/**
 * 压缩结果的预算组装器（2026-10-21 从 `ContextCompactor` 拆出）。
 *
 * 为什么单独成类：压缩器已贴着「文件行数上限」门禁，而 pinned system 段的加入让组装逻辑
 * （摘要 + 最近消息 + 预算兜底）变复杂。把「怎么装、丢哪条」抽出来，压缩器只留「何时压、
 * 摘要什么」；两条路径（首次压缩 / 游标复用）继续共用同一实现，保证结果一致。
 */
export class CompactionComposer {
  /**
   * tail 侧整形的单条上限 = 消息预算 × 该比例（M95）。
   *
   * 为什么 0.6：K §6.2 根因实锤——long-mid 场景最近消息每条 ~2.3K 字 vs 3K 总预算，
   * 丢弃循环救不回（只剩一条也超）。上限取预算的六成：留出 pinned/摘要的份额，
   * 又不把一条正常长消息（如刚粘贴的日志）拦腰截断到不可用。
   */
  private static readonly TAIL_MESSAGE_TOKEN_RATIO = 0.6;

  /**
   * 整形下限（字符，review-r13 P2-4）：低于此值整形产物 ≈ 纯占位符（head/tail 切分
   * 全为 0），毫无信息量——该情形直接跳过整形，走 over_budget 如实留痕。
   */
  private static readonly MIN_SHAPE_CEILING_CHARS = 80;

  /**
   * 组装「pinned system + 摘要 + 最近消息」并保证落入预算。
   *
   * 结构固定为 `[pinned..., summary, ...tail]`：pinned 是常驻指令（world_state / AGENTS.md /
   * 技能），摘要排在它之后，模型先看到不可违反的规则再看到历史摘要。
   * 超预算时只从 tail 的**最旧**一端丢，pinned 与摘要本身永不参与；
   * 丢弃救不回时（tail 消息本身超预算，K §6.2 根因）对超限消息做**预算内确定性整形**，
   * 整形后仍超才如实留痕（不再无条件照发超预算请求）。
   * @param summary 摘要文本。
   * @param tail 最近消息（已收缩并消毒）。
   * @param budget 可用消息预算。
   * @param pinned 前导 system 段（原样保留；缺省为空，兼容旧调用）。
   * @param estimator token 估算器。
   * @returns 预算内的消息数组、丢弃条数与整形条数。
   */
  public static compose(
    summary: string,
    tail: readonly ModelMessage[],
    budget: number,
    pinned: readonly ModelMessage[],
    estimator: TokenEstimator,
  ): {
    readonly messages: readonly ModelMessage[];
    readonly dropped: number;
    readonly shaped: number;
  } {
    const prefix: readonly ModelMessage[] = [...pinned, { role: 'system', content: summary }];
    let final: readonly ModelMessage[] = [...prefix, ...tail];
    let dropped = 0;
    let shaped = 0;
    // 第一层：整轮丢弃（最旧一端，与摘要/pinned 无关）。
    while (final.length > prefix.length + 1 && estimator.estimateMessages(final) > budget) {
      const step = CompactionComposer.dropOldestTurn(final.slice(prefix.length));
      if (step.dropped === 0) break;
      final = [...prefix, ...step.body];
      dropped += step.dropped;
    }
    if (estimator.estimateMessages(final) > budget) {
      // 第二层（M95）：tail 消息本身超预算（丢弃救不回）——对超单条上限的消息做
      // **一遍**确定性整形（整形后长度恒 ≤ 上限份额，不会触发第二轮，天然有界）。
      const step = CompactionComposer.shapeTail(
        final.slice(prefix.length),
        budget,
        estimator,
        estimator.estimateMessages(prefix),
      );
      shaped = step.shaped;
      final = [...prefix, ...step.body];
      // 整形缩小了消息体：再给丢弃循环一次机会（剩余超预算时还能整轮丢）。
      while (final.length > prefix.length + 1 && estimator.estimateMessages(final) > budget) {
        const step = CompactionComposer.dropOldestTurn(final.slice(prefix.length));
        if (step.dropped === 0) break;
        final = [...prefix, ...step.body];
        dropped += step.dropped;
      }
    }
    if (estimator.estimateMessages(final) > budget) {
      // pinned + 摘要 + 最新一条在整形后仍超预算：不再牺牲常驻指令与最新事实，如实留痕。
      log.warn('compaction.compose.over_budget', {
        pinnedMessages: pinned.length,
        messages: final.length,
        budget,
        shaped,
      });
    }
    return { messages: final, dropped, shaped };
  }

  /**
   * tail 侧整形（M95）：对每条超「单条上限」（预算 × {@link TAIL_MESSAGE_TOKEN_RATIO}）的
   * 消息做头尾切分（保留头 60% + 尾 30% 的上限份额），中段替换为留痕占位符。
   *
   * 确定性：切分只依赖消息内容与上限——同一条消息跨步形状稳定（不回滚字节），
   * L2 压缩确定性判据（同会话两次运行投影逐字节一致）不受影响。
   * @param body tail 消息体（按时间顺序）。
   * @param budget 消息预算（token）。
   * @param estimator token 估算器。
   * @param prefixEstimate prefix（pinned + 摘要）的 token 估算——上限须扣除它，否则
   *   prefix 大时整形后仍超预算（整形白做）。
   * @returns 整形后的消息体与本轮整形条数。
   */
  private static shapeTail(
    body: readonly ModelMessage[],
    budget: number,
    estimator: TokenEstimator,
    prefixEstimate: number,
  ): { readonly body: readonly ModelMessage[]; readonly shaped: number } {
    // 上限 = min(预算 × 比例, 预算 − prefix 占用)。
    // 单位口径（review-r13 P2-3）：`maxChars` 传给 HeadTailTrimmer 的是**字符**，ceiling 是
    // **token**——按 CJK ≈1 token/字符标定（本探针/判据场景的主语种）；ASCII 消息实际
    // 可容纳 token 只有上限的 ~1/4，方向安全（恒不超预算）但偏保守，属诚实边界。
    const ceiling = Math.max(
      1,
      Math.min(
        Math.floor(budget * CompactionComposer.TAIL_MESSAGE_TOKEN_RATIO),
        Math.max(1, Math.floor(budget - prefixEstimate)),
      ),
    );
    // 退化守卫（review-r13 P2-4）：上限低于整形占位符自身长度时，整形只会把内容清成
    // 占位符（head/tail 均 0 切分）——跳过整形，走 over_budget 如实留痕（不假装治过）。
    if (ceiling < CompactionComposer.MIN_SHAPE_CEILING_CHARS) {
      return { body, shaped: 0 };
    }
    let shaped = 0;
    const out = body.map((message) => {
      if (estimator.estimateMessage(message) <= ceiling) {
        return message;
      }
      const split = HeadTailTrimmer.split(message.content, {
        maxChars: ceiling,
        headRatio: 0.6,
        tailRatio: 0.3,
      });
      if (split === undefined) {
        return message;
      }
      shaped += 1;
      return {
        ...message,
        content: HarnessTexts.context('tailMessageShaped', {
          head: split.head,
          count: String(split.removedChars),
          tail: split.tail,
        }),
      };
    });
    return { body: out, shaped };
  }

  /**
   * 预算兜底：从最旧一端逐条丢弃，但**永不动前导 system 段**（系统提示/安全约束），
   * 同时保留最后一条（最新事实），避免预算极紧时把用户刚说的话也丢掉。
   * @param messages 候选消息（按时间顺序）。
   * @param budget 可用消息预算。
   * @param estimator token 估算器。
   * @returns 预算内的消息与实际丢弃条数。
   */
  public static dropOldest(
    messages: readonly ModelMessage[],
    budget: number,
    estimator: TokenEstimator,
  ): { readonly messages: readonly ModelMessage[]; readonly dropped: number } {
    const sanitized = ToolRoundSanitizer.sanitizeToolRounds(messages);
    const prefixCount = CompactionComposer.leadingSystemCount(sanitized);
    const prefix = sanitized.slice(0, prefixCount);
    let body: readonly ModelMessage[] = sanitized.slice(prefixCount);
    let dropped = 0;
    while (body.length > 1 && estimator.estimateMessages([...prefix, ...body]) > budget) {
      const step = CompactionComposer.dropOldestTurn(body);
      if (step.dropped === 0) break;
      body = step.body;
      dropped += step.dropped;
    }
    const current = [...prefix, ...body];
    if (estimator.estimateMessages(current) > budget) {
      log.warn('compaction.drop.over_budget', {
        messages: current.length,
        systemMessages: prefix.length,
      });
    }
    return { messages: current, dropped };
  }

  /**
   * 从最旧一端丢弃**一整个对话轮**（而不是逐条丢）。
   *
   * 逐条丢 + 事后 sanitize 会把一个工具轮从中间切开：实测一次丢掉「user + 整轮工具结果」
   * 4 条，只剩 pinned + 摘要，模型看不到最新指令/结果。按轮丢的边界：
   *  - 从 body[0] 开始，找到**下一个 user 消息**（它就是下一轮起点）；
   *  - 找不到下一个 user（body 全是 assistant/tool）时，只保留最后一条（最新事实）。
   * @param body 已去前导 system 的消息体。
   * @returns 丢弃后的消息体与实际丢弃条数。
   */
  private static dropOldestTurn(body: readonly ModelMessage[]): {
    readonly body: readonly ModelMessage[];
    readonly dropped: number;
  } {
    if (body.length <= 1) {
      return { body, dropped: 0 };
    }
    let end = 1;
    while (end < body.length && body[end]?.role !== 'user') end += 1;
    // 没有下一轮起点：保留最后一条，避免把「最新事实」一起丢光。
    if (end >= body.length) end = body.length - 1;
    const next = ToolRoundSanitizer.sanitizeToolRounds(body.slice(end));
    return { body: next, dropped: body.length - next.length };
  }

  /**
   * 取前导连续 system 消息（原样引用）。
   *
   * 这些消息是 harness 编排的**常驻指令**（world_state / AGENTS.md / 技能注入），
   * 不是可折叠的对话历史；压缩时必须钉在结果头部，否则模型会失去行为约束。
   * @param messages 消息数组。
   * @returns 前导 system 消息（可能为空）。
   */
  public static leadingSystemMessages(messages: readonly ModelMessage[]): ModelMessage[] {
    return messages.slice(0, CompactionComposer.leadingSystemCount(messages));
  }

  /**
   * 前导连续 system 消息的条数。
   * @param messages 消息数组。
   * @returns 条数。
   */
  private static leadingSystemCount(messages: readonly ModelMessage[]): number {
    let count = 0;
    while (messages[count]?.role === 'system') count += 1;
    return count;
  }
}
