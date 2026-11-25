import type { Span } from "./span.ts";

/** trace 导出端口。 */
export interface TraceExporterPort {
  readonly name: string;
  /** 导出一批 span（失败静默，不阻断主流程——可观测性不得反噬业务）。 */
  export(spans: readonly Span[]): Promise<void>;
  /** 刷新缓冲（进程退出前调用）。 */
  flush(): Promise<void>;
}
