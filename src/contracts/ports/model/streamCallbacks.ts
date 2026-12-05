import type { ToolInputDelta } from './toolInputDelta.ts';

/** 模型流式回调。 */
export interface StreamCallbacks {
  /** Discard provisional output of the preceding attempt before retrying. */
  readonly onReset?: (attempt: number) => void;
  /**
   * 是否允许「已向调用方投递增量后整条重放」。
   *
   * 缺省 false：一旦投递过文本/工具增量，重试会重复计费并在 UI 留下重复内容，
   * 因此重试层把错误冻结为不可重试。只有**确实能撤回已投递输出**的调用方
   * （例如自建可回滚的渲染层）才可显式打开。`onReset` 只负责撤回展示，
   * **不再**隐含「允许重放」。
   */
  readonly allowReplayAfterDelivery?: boolean;
  readonly onText: (text: string) => void;
  /** 工具输入增量（可选；模型不支持或不触发工具时不调用）。 */
  readonly onToolInput?: (delta: ToolInputDelta) => void;
}
