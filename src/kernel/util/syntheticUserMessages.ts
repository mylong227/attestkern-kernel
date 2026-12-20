import { HarnessTexts } from '../util/harnessTexts/harnessTexts.ts';

/**
 * 合成 user 消息的**唯一标记口径**（2026-11-08 审计 P1）。
 *
 * ## 为什么需要
 *
 * 上下文组装器会把三类**非用户输入**的内容投影成 `role:'user'` 消息（保持 OpenAI 契约）：
 *  - 回合 diff 回灌（`[上一回合的实际改动 diff]`）；
 *  - 工具读取的文件附件（`[工具读取的文件附件]`）；
 *  - 回滚墓碑说明（`[系统] …`）。
 *
 * 压缩重建器把折叠段里的 user 消息当作「用户原始请求」摘录，于是这些合成消息会挤掉真正的
 * 任务陈述：一个只有 6 条 diff 回灌的折叠段，重建产物里连一句用户请求都没有。
 *
 * ## 为什么不加字段
 *
 * `ModelMessage` 是 provider 共享契约（`src/contracts/`），本项不拥有该文件；用可选字段会
 * 要求改契约且所有 provider 适配器都要忽略它。更小的改动面是**共享前缀常量**：生产者用
 * 同一常量拼消息，消费者用同一谓词过滤，两处不会再漂移。
 *
 * 判据刻意只认**行首前缀**（不是任意包含）：真实用户消息正文里偶尔引用这些文案不会
 * 被误判，而组装器的合成消息恒以这些前缀开头。
 *
 * 2026-11-08：前缀文案外置到 `defaults/harness-texts.json#syntheticMessages`，类只保留
 * 读取入口；持久化事件里的旧前缀与出厂值逐字一致，历史会话仍可识别。
 */
export class SyntheticUserMessages {
  /** 回合 diff 回灌消息的前缀（`ContextAssembler.appendTurnDiff` 生产）。 */
  public static get TURN_DIFF_PREFIX(): string {
    return HarnessTexts.syntheticMessages('turnDiffPrefix');
  }

  /** 工具结果附件汇总消息的前缀（`ContextAssembler.flushPendingAttachments` 生产）。 */
  public static get TOOL_ATTACHMENT_PREFIX(): string {
    return HarnessTexts.syntheticMessages('toolAttachmentPrefix');
  }

  /** 回滚墓碑说明的前缀（`ContextAssembler` 的 rollback 分支生产）。 */
  public static get SYSTEM_NOTE_PREFIX(): string {
    return HarnessTexts.syntheticMessages('systemNotePrefix');
  }

  /**
   * 判断一条 user 消息文案是否由组装器合成。
   * @param content 消息正文。
   * @returns 以任一合成前缀开头时为 true。
   */
  public static isSynthetic(content: string): boolean {
    return [
      SyntheticUserMessages.TURN_DIFF_PREFIX,
      SyntheticUserMessages.TOOL_ATTACHMENT_PREFIX,
      SyntheticUserMessages.SYSTEM_NOTE_PREFIX,
    ].some((prefix) => content.startsWith(prefix));
  }
}
