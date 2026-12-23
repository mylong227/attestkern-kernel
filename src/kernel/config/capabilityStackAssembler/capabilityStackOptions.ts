import type { CapabilityConfig } from "../../../contracts/ports/config/capabilityConfig.ts";
import type { SkillRegistry } from "../../skill/install/registry.ts";

/** 装配选项。 */
export interface CapabilityStackOptions {
  /** 已装配的技能注册表（**同一份**，不复制）。 */
  readonly skillRegistry: SkillRegistry;
  /** 配置段（缺省 = 不装配）。 */
  readonly config?: CapabilityConfig | undefined;
}
