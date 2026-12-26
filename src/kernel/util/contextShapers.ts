import type { ModelMessage } from '../../contracts/ports/model/model.ts';
import { ConfigPolicyDefaults } from '../core/api/policy.ts';
import { HarnessTexts } from '../core/api/messages.ts';
import { ToolRoundSanitizer } from '../util/toolRoundSanitizer.ts';
import { TokenEstimator } from '../../foundation/tokenEstimator.ts';
import type { ContextShaperOptions } from "./contextShapers/contextShaperOptions.ts";
import { HeadTailTrimmer } from '../../foundation/headTailTrimmer.ts';
export type { ContextShaperOptions } from "./contextShapers/contextShaperOptions.ts";
export type { ContextShaperReport } from "./contextShapers/contextShaperReport.ts";

import type { ContextShaperReport } from "./contextShapers/contextShaperReport.ts";

/**
 * 上下文分层削减（CTX-01，2026-10-20）。
 *
 * 为什么放在压缩器之前：摘要压缩是**最贵**的一层（要调模型、会丢细节）。在它之前先用
 * 零成本/低成本的两层削掉“明显不该进上下文”的东西——超长工具输出的中段、已经完成且
 * 不再被引用的旧工具轮——能让摘要触发更晚、保留更多近期事实。
 *
 * 两层都是**保守**的：只动 `role:'tool'` 的内容，不动 user/assistant/system；裁剪后统一跑
 * `ToolRoundSanitizer`，避免留下 orphan tool 导致上游 400。
 */
export class ContextShapers {
  /** 默认单条工具结果裁剪阈值（字符）。 */
  public static readonly DEFAULT_MAX_TOOL_CHARS = ConfigPolicyDefaults.maxToolChars;

  /** 默认单条 user/assistant 超大消息裁剪阈值（字符，约 12k token）。 */
  public static readonly DEFAULT_MAX_MESSAGE_CHARS = 48_000;

  /** 默认开始剪旧工具轮的比例。 */
  public static readonly DEFAULT_SNIP_AT_RATIO = 0.6;

  /** 默认保留最近工具结果条数。 */
  public static readonly DEFAULT_KEEP_RECENT_TOOL_RESULTS = 6;

  /** 共享估算器（内部缓存有界；与全仓 token 记账同一口径，CJK 按字计）。 */
  private static readonly ESTIMATOR = new TokenEstimator();

  /**
   * 应用分层削减。
   * @param messages 原始投影消息。
   * @param options 削减选项（缺省使用默认阈值）。
   * @returns 削减后的消息与报告。
   */
  public static apply(
    messages: readonly ModelMessage[],
    options: ContextShaperOptions = {},
  ): { readonly messages: readonly ModelMessage[]; readonly report: ContextShaperReport } {
    const beforeChars = ContextShapers.charsOf(messages);
    const aggressive = options.aggressive === true;
    // 先裁 user/assistant 的超大单条消息，再裁工具结果：后者是常态、前者是兜底。
    const oversized = ContextShapers.trimOversizedMessages(
      messages,
      options.maxMessageChars ?? ContextShapers.DEFAULT_MAX_MESSAGE_CHARS,
    );
    // 2026-10-21：头尾裁剪对所有超长工具结果生效（确定性）。只裁最新一条会让旧消息在
    // 下一步恢复全文，token 省不下来且前缀缓存从该点断裂——这是实测的「每步回滚」缺陷。
    const trimmed = ContextShapers.trimToolResults(
      oversized.messages,
      options.maxToolChars ?? ContextShapers.DEFAULT_MAX_TOOL_CHARS,
    );
    const snipped = aggressive
      ? ContextShapers.snipStaleToolResults(trimmed.messages, {
          snipAtRatio: options.snipAtRatio ?? ContextShapers.DEFAULT_SNIP_AT_RATIO,
          keepRecent:
            options.keepRecentToolResults ?? ContextShapers.DEFAULT_KEEP_RECENT_TOOL_RESULTS,
          contextWindowTokens: options.contextWindowTokens ?? 128_000,
          estimator: options.tokenEstimator ?? ContextShapers.ESTIMATOR,
        })
      : { messages: trimmed.messages, count: 0 };
    return {
      messages: snipped.messages,
      report: {
        trimmedToolResults: trimmed.count,
        trimmedMessages: oversized.count,
        snippedToolResults: snipped.count,
        beforeChars,
        afterChars: ContextShapers.charsOf(snipped.messages),
      },
    };
  }

  /**
   * 第零层：单条 user/assistant 超大消息头尾裁剪。
   *
   * 工具结果有外溢器兜底，但 user/assistant 没有——一条 1 MB 的粘贴内容会恒超窗。
   * 保留头 60% + 尾 30%，中段替换为可检索的裁剪标记（确定性，跨步不变）。
   * @param messages 消息列表。
   * @param maxChars 单条阈值。
   * @returns 裁剪后的消息与条数。
   */
  private static trimOversizedMessages(
    messages: readonly ModelMessage[],
    maxChars: number,
  ): { readonly messages: readonly ModelMessage[]; readonly count: number } {
    let count = 0;
    const out = messages.map((message) => {
      if (message.role !== 'user' && message.role !== 'assistant') return message;
      const split = HeadTailTrimmer.split(message.content, {
        maxChars,
        headRatio: 0.6,
        tailRatio: 0.3,
      });
      if (split === undefined) return message;
      count += 1;
      return {
        ...message,
        content: HarnessTexts.context('messageTrimmed', {
          head: split.head,
          count: String(split.removedChars),
          tail: split.tail,
        }),
      };
    });
    return { messages: out, count };
  }

  /**
   * 第一层：超长工具结果头尾裁剪（对所有超长结果生效，保证跨步确定性）。
   * @param messages 消息列表。
   * @param maxChars 单条阈值。
   * @returns 裁剪后的消息与条数。
   */
  private static trimToolResults(
    messages: readonly ModelMessage[],
    maxChars: number,
  ): { readonly messages: readonly ModelMessage[]; readonly count: number } {
    let count = 0;
    const out = messages.map((message) => {
      if (message.role !== 'tool' || message.content.length <= maxChars) return message;
      const split = HeadTailTrimmer.split(message.content, {
        maxChars,
        headRatio: 0.7,
        tailRatio: 0.2,
      });
      if (split === undefined) return message;
      count += 1;
      return {
        ...message,
        content: HarnessTexts.context('toolResultTrimmed', {
          head: split.head,
          count: String(split.removedChars),
          tail: split.tail,
        }),
      };
    });
    return { messages: out, count };
  }

  /**
   * 第二层：超过预算比例时剪掉较旧的工具结果（保留最近 N 条）。
   * @param messages 消息列表。
   * @param opts 阈值。
   * @returns 剪枝后的消息与条数。
   */
  private static snipStaleToolResults(
    messages: readonly ModelMessage[],
    opts: {
      readonly snipAtRatio: number;
      readonly keepRecent: number;
      readonly contextWindowTokens: number;
      readonly estimator: TokenEstimator;
    },
  ): { readonly messages: readonly ModelMessage[]; readonly count: number } {
    // 2026-12-12 CR P1-4：按 token 估算（与记账同口径）而不是「窗口 × 4 = 字符」。
    // 旧口径对纯中文内容把阈值放大 4 倍（CJK 1 字 = 1 token），真超窗时判定「未超」。
    if (opts.estimator.estimateMessages(messages) <= opts.contextWindowTokens * opts.snipAtRatio) {
      return { messages, count: 0 };
    }
    const toolIndexes: number[] = [];
    for (let i = 0; i < messages.length; i += 1) {
      if (messages[i]?.role === 'tool') toolIndexes.push(i);
    }
    if (toolIndexes.length <= opts.keepRecent) {
      return { messages, count: 0 };
    }
    const drop = new Set(toolIndexes.slice(0, toolIndexes.length - opts.keepRecent));
    const kept = messages.filter((_message, index) => !drop.has(index));
    // 剪掉 tool 后必须重新消毒，避免 orphan tool / assistant.tool_calls 缺响应。
    return { messages: ToolRoundSanitizer.sanitizeToolRounds(kept), count: drop.size };
  }

  /**
   * 估算消息字符数（只用于比例判断，不用于计费）。
   * @param messages 消息列表。
   * @returns 字符总数。
   */
  private static charsOf(messages: readonly ModelMessage[]): number {
    return messages.reduce((sum, message) => sum + message.content.length, 0);
  }
}
