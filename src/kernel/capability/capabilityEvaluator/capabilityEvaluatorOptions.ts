import type { CapabilitySchemaRegistryPort, EvalContext } from "../../../contracts/ports/capability.ts";

/** 评估器选项。 */
export interface CapabilityEvaluatorOptions {
  /** 类型注册表（度量口径的唯一来源）。 */
  readonly schemas: CapabilitySchemaRegistryPort;
  /** 评估器标识（进判据来源与 `fitness.evaluator`；缺省 `capability-evaluator`）。 */
  readonly evaluator?: string | undefined;
  /** 评估上下文透传（工况桶键等；缺省只带评估器标识）。 */
  readonly context?: EvalContext | undefined;
}
