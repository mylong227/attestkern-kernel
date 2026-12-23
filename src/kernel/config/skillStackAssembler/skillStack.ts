import { SkillRegistry } from "../../skill/install/registry.ts";

/**
 * 技能栈切片：直接并入 `ResolvedConfig` 的字段子集。
 */
export interface SkillStack {
  /** 受种技能注册表：亦可注入 Agent 增强技能匹配。 */
  readonly skillRegistry: SkillRegistry;
}
