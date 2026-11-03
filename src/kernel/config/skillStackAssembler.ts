import { SkillRegistry } from '../skill/skillRegistry.ts';
import { SkillMdDiscovery } from '../skill/skillMdDiscovery.ts';
import type { OmniHarnessConfig } from '../../contracts/ports/config/omniHarnessConfig.ts';

/**
 * 技能栈装配（2026-11-04 拆线，盘点 §4.5 / PLAN §9）：
 * 保留**真实技能系统**（配置技能池 + 工作区 SKILL.md 发现，受 workspace trust 约束），
 * 删除隐喻算子层——CRISPR 编辑 / 相变固化 / 分形刻蚀 / 元素组合 / 对称破缺 / 禁闭
 * （作者自评 L0「命名级」「非基因编辑」「无动力学」，由常量探针驱动，从未观察过真实行为；
 * 实现存档于 git 历史 attic/2026-11-03）。
 */
export class SkillStackAssembler {
  /**
   * 装配技能栈（组合根一侧）。
   * @param partial 未解析的运行配置。
   * @returns 技能栈切片（技能注册表恒存在）。
   */
  public static assembleSkillStack(partial: OmniHarnessConfig): SkillStack {
    // 受种技能注册表：从配置技能池构造（空池亦安全）。
    const skillRegistry = new SkillRegistry();
    const seen = new Set<string>();
    if (partial.skills !== undefined) {
      for (const skill of partial.skills) {
        skillRegistry.register(skill);
        seen.add(skill.name);
      }
    }
    // INT-04（2026-10-21）：工作区 SKILL.md 自动发现；显式配置/CLI 同名优先。
    // 2026-10-22：未信任工作区不得自动注入项目技能（否则绕过 workspace trust）。
    if (partial.allowWorkspaceSkills !== false) {
      for (const meta of SkillMdDiscovery.list(partial.workspaceRoot)) {
        if (seen.has(meta.name)) continue;
        // A7：先只登记元数据参与检索，选中时才读正文（避免发现即加载全文）。
        skillRegistry.registerLazy(
          {
            name: meta.name,
            description: meta.description,
            instructions: '',
            trust: 'workspace',
            ...(meta.tags !== undefined ? { tags: meta.tags } : {}),
          },
          () => SkillMdDiscovery.load(partial.workspaceRoot, meta.name),
        );
        seen.add(meta.name);
      }
    }
    return { skillRegistry };
  }
}

/**
 * 技能栈切片：直接并入 `ResolvedConfig` 的字段子集。
 */
export interface SkillStack {
  /** 受种技能注册表：亦可注入 Agent 增强技能匹配。 */
  readonly skillRegistry: SkillRegistry;
}
