import type { OutputMode } from "./outputMode.ts";

/** 渲染选项。 */
export interface RenderOptions {
  /** 命中上限。 */
  readonly maxResults: number;
  /** 每个命中额外返回的上下文行数。 */
  readonly context: number;
  /** 输出模式。 */
  readonly mode: OutputMode;
}
