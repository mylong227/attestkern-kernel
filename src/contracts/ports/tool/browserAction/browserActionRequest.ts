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
  /** 等待超时（wait_for，毫秒）。 */
  readonly timeoutMs?: number | undefined;
}
