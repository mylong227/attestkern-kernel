import type { TraceArgsMatchMode } from "./traceArgsMatchMode.ts";
import type { TraceMatchMode } from "./traceMatchMode.ts";

/** 匹配选项。 */
export interface TraceMatchOptions {
  /** 匹配档位（缺省 strict）。 */
  readonly mode?: TraceMatchMode | undefined;
  /** 参数比对档位（缺省 ignore——只比工具名）。 */
  readonly argsMatch?: TraceArgsMatchMode | undefined;
  /** 按工具名覆盖参数比对档位（工具名 → 档位；覆盖全局 argsMatch）。 */
  readonly argsMatchOverrides?: Readonly<Record<string, TraceArgsMatchMode>> | undefined;
}
