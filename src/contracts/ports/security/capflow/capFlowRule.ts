import type { SourceCapability } from './sourceCapability.ts';
import type { CapFlowAction } from "./capFlowAction.ts";

/** 一条声明式规则：来源能力命中 + sink 工具命中 ⇒ 动作。 */
export interface CapFlowRule {
  /** 来源能力（规则命中的必要条件之一）。 */
  readonly source: SourceCapability;
  /** sink 工具名集合（精确名；`mcp_` 前缀按前缀通配）。 */
  readonly sinks: readonly string[];
  /** 命中动作。 */
  readonly action: CapFlowAction;
}
