import type { ModelMessage } from '../../contracts/ports/model/model.ts';
import { ArrayAt } from '../../foundation/arrayAt.ts';

/**
 * ToolRoundSanitizer —— 由本文件原顶层函数归并而来（每个方法对应一个原函数，语义与签名逐字保留）。
 */
export class ToolRoundSanitizer {
  /**
   * 规整消息序列中的工具调用/响应配对，确保 OpenAI/DeepSeek 兼容 API 不再因
   * 协议校验返回 HTTP 400。OpenAI 的实际规则（按消息出现顺序）共有两条强约束：
   *
   * 1. `role:'tool'` 必须**紧邻**前序 `assistant.tool_calls` 中某条 id 的响应；
   *    且前序 assistant 必须存在对应 `tool_calls.id`。
   * 2. 任何带 `tool_calls` 的 assistant 消息之后，必须**紧邻**该轮所有
   *    `tool_call_id` 的 tool 响应，缺一不可。
   *
   * 历史教训（#OBS-8，2026-09-08 二次复现）：
   *  - v33 走"全局存在"——仍会触发 400（partial response）。
   *  - v34 走"丢整段"——太狠，把含 reasoning / text 的整段 assistant 全丢，
   *    模型失去上文而死循环调工具不产文（hasText:false）。
   *  - v35（当前）：走"最低破坏"——从 assistant.toolCalls 移除未响应的 id，
   *    丢弃未被任何 assistant 紧邻认领的 orphan tool 消息。assistant 本体
   *    （含 reasoning_content / content）始终保留，OpenAI 校验也满足。
   *
   * 计算与重建算法（2026-11-12 审计 P1/M53 修复）：
   *   顺序扫到 assistant+toolCalls 时，先按旧口径收集**紧邻**（中间无 user/system、
   *   id 属于本轮）的响应 id 作为合法集合；重建改为「assistant + 紧邻响应**成组消费**」
   *   ——assistant 只保留本轮紧邻响应中实际存在的 id，并把那些响应**紧跟其后**重放，
   *   不再全局按 id 过滤。旧实现只查「id 在集合」不查位置：复制的响应、隔了 user 的
   *   响应都能存活，输出仍触发 400（恰好是本类要修的输入形态）。
   */
  public static sanitizeToolRounds(messages: readonly ModelMessage[]): ModelMessage[] {
    // 1) 计算「合法 toolCallId」：必须紧邻某 assistant.tool_calls 出现（旧口径保留）。
    const validIds = new Set<string>();
    for (let i = 0; i < messages.length; i++) {
      const m = ArrayAt.at(messages, i);
      if (m.role !== 'assistant' || m.toolCalls === undefined || m.toolCalls.length === 0) continue;
      const expected = new Set(m.toolCalls.map((tc) => tc.id));
      for (let j = i + 1; j < messages.length; j++) {
        const t = ArrayAt.at(messages, j);
        if (t.role !== 'tool' || t.toolCallId === undefined) break;
        if (!expected.has(t.toolCallId)) break;
        if (validIds.has(t.toolCallId)) break; // id 在协议上必须唯一，重复即终止本轮
        validIds.add(t.toolCallId);
      }
    }

    // 2) 重建：assistant 与其紧邻响应成组消费。
    const out: ModelMessage[] = [];
    for (let i = 0; i < messages.length; i++) {
      const m = ArrayAt.at(messages, i);
      if (m.role === 'tool') {
        // 非本轮成员的孤儿 tool（上一轮已消费的响应、隔了 user 的响应、无 id）→ 丢弃。
        continue;
      }
      if (m.role === 'assistant' && m.toolCalls !== undefined && m.toolCalls.length > 0) {
        // 收集本轮**紧邻** tool 消息（id ∈ 本轮 calls 且全局合法、每 id 至多一次）。
        const expected = new Set(m.toolCalls.map((tc) => tc.id));
        const adjacent: ModelMessage[] = [];
        const consumedIds = new Set<string>();
        for (let j = i + 1; j < messages.length; j++) {
          const t = ArrayAt.at(messages, j);
          if (t.role !== 'tool' || t.toolCallId === undefined) break;
          if (!expected.has(t.toolCallId) || !validIds.has(t.toolCallId)) break;
          if (consumedIds.has(t.toolCallId)) break;
          consumedIds.add(t.toolCallId);
          adjacent.push(t);
        }
        const kept = m.toolCalls.filter((tc) => consumedIds.has(tc.id));
        if (kept.length === m.toolCalls.length) {
          out.push(m);
        } else if (kept.length > 0) {
          out.push({ ...m, toolCalls: kept });
        } else {
          // 该 assistant 的所有 toolCall 都缺紧邻响应，但 assistant 仍含 reasoning/text，
          // 保留本体（去掉 toolCalls 字段），避免下游判定 "assistant with tool_calls" 触发
          // "insufficient tool messages" 校验。
          out.push({ ...m, toolCalls: undefined });
        }
        // 成组重放紧邻响应（顺序保持原文件序）。
        for (const response of adjacent) out.push(response);
        i += adjacent.length; // 跳过已消费区间。
        continue;
      }
      out.push(m);
    }
    return out;
  }
}
