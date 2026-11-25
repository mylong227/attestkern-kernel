import type { BrowserUnavailableKind } from "./browserUnavailableKind.ts";

/** 探测结果。 */
export interface BrowserAvailabilityReport {
  /** 是否具备截图能力（有浏览器，或有一个可连的 CDP 端点）。 */
  readonly available: boolean;
  /** 命中的浏览器可执行文件绝对路径（未命中为 null）。 */
  readonly executable: string | null;
  /** 使用的外部 CDP 端点（未配置为 null）。 */
  readonly endpoint: string | null;
  /** 不可用时的类别；可用时为 null。 */
  readonly kind: BrowserUnavailableKind | null;
  /** 人话原因（不可用时即**可执行**的补救说明）。 */
  readonly reason: string;
  /** 依序尝试过的浏览器候选路径（排错用）。 */
  readonly searched: readonly string[];
}
