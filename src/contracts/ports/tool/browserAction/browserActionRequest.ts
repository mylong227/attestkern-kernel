import type { BrowserActionKind } from './browserActionKind.ts';

/** 一次浏览器动作请求（参数由工具层校验/夹紧）。 */
export interface BrowserActionRequest {
  /** 动作类型。 */
  readonly kind: BrowserActionKind;
  /** `goto` 的目标地址（http/https/data）。 */
  readonly url?: string | undefined;
  /** CSS 选择器（click/type/wait_for）。 */
  readonly selector?: string | undefined;
  /** 要输入的文本（type）。 */
  readonly text?: string | undefined;
  /** 按键名（press：Enter/Tab/Escape/Backspace/ArrowUp/...）。 */
  readonly key?: string | undefined;
  /** 滚动增量（scroll，像素）。 */
  readonly dx?: number | undefined;
  readonly dy?: number | undefined;
  /** 等待超时（wait_for，毫秒；由工具层按 limits 夹紧）。 */
  readonly timeoutMs?: number | undefined;
  /**
   * 会话取消信号（R4/p20-6）。
   *
   * 工具层把 `ToolContext.signal` 透传进来：动作执行期间按 Stop 必须真正中止（点/输入/加载
   * 都是可长等的操作），而不是等满超时再返回一个「动作失败」。取消不是失败——引擎应把
   * AbortError 原样上抛，由上层取消分类收尾。
   */
  readonly signal?: AbortSignal | undefined;
}
