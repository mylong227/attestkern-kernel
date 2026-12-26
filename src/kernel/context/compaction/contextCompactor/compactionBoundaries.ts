import type { CompactionState } from '../../../../contracts/ports/context/compactionState.ts';
import type { ModelMessage } from '../../../../contracts/ports/model/model.ts';
import { ContextImageBudget } from '../../contextImageBudget.ts';
import type { CompactionStateAuditResult } from '../compactionStateAudit.ts';
import type { CompactionTriggerSignalsResult } from '../compactionTriggerSignals.ts';

/** 上下文压缩的纯边界、收缩角色判定与证据组装（无 I/O，实例不持有状态）。 */
export class CompactionBoundaries {
  /**
   * 可收缩角色判定：会话内容（user / assistant / tool）可收缩；system 由 harness 精心编排，不动。
   * @param message 待判定消息。
   * @returns 该消息是否属于可收缩角色。
   */
  public static isShrinkable(message: ModelMessage): boolean {
    return message.role === 'user' || message.role === 'assistant' || message.role === 'tool';
  }


  /**
   * head 里是否有**值得折叠的对话内容**（至少一条非空 user / assistant 消息）。
   *
   * head = [system]（边界落在 1）时拿去调摘要模型，只会得到「任务目标：无（历史为空…）」的
   * 零信息摘要还被当成正式折叠结果（2026-10-07 真机实测）——摘要的前提是**有对话可摘**。
   * @param head 候选折叠段。
   * @returns 存在可折叠对话为 true。
   */
  public static hasFoldableConversation(head: readonly ModelMessage[]): boolean {
    return head.some(
      (m) => (m.role === 'user' || m.role === 'assistant') && m.content.trim() !== '',
    );
  }


  /**
   * 把压缩时的 shadow 证据挂到写回游标上（alpha.21）：状态审计与触发信号随
   * `ATTESTKERN_COMPACTION_V1` 事件持久化，上下文面板无需重算即可如实呈现。
   *
   * shadow 语义不变——证据只存不改，压缩产物/时机零变化。审计/信号缺省时原样返回。
   * @param state 新游标
   * @param audit 状态审计结论
   * @param signals 触发信号
   * @returns 带证据的游标（不修改入参）
   */
  public static withEvidence(
    state: CompactionState,
    audit: CompactionStateAuditResult,
    signals: CompactionTriggerSignalsResult,
  ): CompactionState {
    return {
      compactedUpTo: state.compactedUpTo,
      headHash: state.headHash,
      summary: state.summary,
      audit: {
        ok: audit.ok,
        missing: [...audit.missing],
        checked: { ...audit.checked },
      },
      signals: {
        budgetRatio: signals.budgetRatio,
        turns: signals.turns,
        toolResultShare: signals.toolResultShare,
        repetitionRate: signals.repetitionRate,
        combinedWouldTrigger: signals.combinedWouldTrigger,
      },
    };
  }


  /**
   * 消息里图片附件的**保守 token 估算**（每张 {@link ContextImageBudget.IMAGE_TOKEN_ESTIMATE}）。
   *
   * 为什么不改 `TokenEstimator`：它的记账口径被 Rust 原生实现逐位镜像
   *（`crates/attestkern-napi/src/handler.rs::accountable_text`），单边改动会让「原生开/关」给出
   * 不同的压缩时机。这里只在**压缩预算**上扣减，不改变对外记账口径。
   *
   * @param messages 待压缩消息。
   * @returns 图片附件对应的 token 估算（无图为 0）。
   */
  public static imageTokensOf(messages: readonly ModelMessage[]): number {
    let count = 0;
    for (const message of messages) {
      count += message.images?.length ?? 0;
      for (const file of message.files ?? []) {
        if (file.mediaType.startsWith('image/')) count += 1;
      }
    }
    return count * ContextImageBudget.IMAGE_TOKEN_ESTIMATE;
  }


  /**
   * 把候选边界左移到**工具轮之外**：tail 不得从 tool 消息开始（assistant 已进 head），
   * 也不得从 assistant(tool_calls) 开始（其结果必在 tail）——两者都是把一个工具轮切两半。
   * @param messages 全量消息（良构投影：tool 消息的配对 assistant 必在其前）。
   * @param start 初始候选边界（`messages.length - keepCount`，可为负/越界）。
   * @returns 轮对齐后的边界（≥ 0；0 表示无可折叠 head，走丢弃兜底）。
   */
  public static roundAlignedBoundary(messages: readonly ModelMessage[], start: number): number {
    let headEnd = Math.max(0, Math.min(start, messages.length));
    while (headEnd > 0) {
      // 直接下标读取：`ArrayAt.at` 在 headEnd === messages.length（keepRecent=0 的合法配置）
      // 时会抛 RangeError，把「不保留最近消息」变成整个压缩流程失败。这里用越界即 undefined
      // 的普通读取，让下面的守卫真正生效。
      const message = messages[headEnd];
      if (message === undefined) {
        break;
      }
      if (message.role === 'tool') {
        // 左移穿过结果，去认领其 assistant（下一轮迭代命中下方分支）。
        headEnd -= 1;
        continue;
      }
      if (message.role === 'assistant' && (message.toolCalls?.length ?? 0) > 0) {
        // 工具轮整体让给 tail（结果必在该 assistant 之后、全在 tail 侧）。
        headEnd -= 1;
        continue;
      }
      break;
    }
    return headEnd;
  }
}
