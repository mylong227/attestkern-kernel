import type { CapabilitySchemaRegistryPort } from "../../../contracts/ports/capability.ts";
import type { PromotionLedgerPort } from "../../../contracts/ports/runtime/evolution.ts";
import { SkillRegistry } from "../../skill/skillRegistry.ts";

/** 注册表装配项。 */
export interface CapabilityRegistryOptions {
  /** 类型注册表（`put` 的校验与默认档来源；必填，无它则「未注册类型即拒」无从谈起）。 */
  readonly schemas: CapabilitySchemaRegistryPort;
  /** 内部技能注册表（缺省新建；传入 = 与既有状态源共用同一份技能表）。 */
  readonly skills?: SkillRegistry | undefined;
  /** 晋升台账（治理变更留账；**缺省 = 治理变更一律拒绝**——无账不生效）。 */
  readonly ledger?: PromotionLedgerPort | undefined;
}
