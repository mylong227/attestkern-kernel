import type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
import type { SkillMdDiscovery } from '../skill/install/registry.ts';
import { SkillRegistry } from '../skill/install/registry.ts';
import type { SkillStack } from "./skillStackAssembler/skillStack.ts";

/**
 * 技能栈装配（2026-11-04 拆线，盘点 §4.5 / PLAN §9）：
 * 保留**真实技能系统**（配置技能池 + 工作区 SKILL.md 发现，受 workspace trust 约束），
 * 删除隐喻算子层——CRISPR 编辑 / 相变固化 / 分形刻蚀 / 元素组合 / 对称破缺 / 禁闭
 * （作者自评 L0「命名级」「非基因编辑」「无动力学」，由常量探针驱动，从未观察过真实行为；
 * 实现存档于 git 历史 attic/2026-11-03）。
 */
export class SkillStackAssembler {
  public constructor(private readonly discovery: SkillMdDiscovery) {}

  /**
   * 装配技能栈（组合根一侧）。
   * @param partial 未解析的运行配置。
   * @returns 技能栈切片（技能注册表恒存在）。
   */
  public assemble(partial: AttestConfig): SkillStack {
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
    // 2026-12-12 CR4：闸门改成**显式开启**（`=== true`）。此前缺省（undefined）恒扫描，而
    // 全仓没有任何生产接线会传 false——「clone 一个仓库并启动」即可让仓库作者往系统提示
    // 写指令。项目技能注入系统提示必须由宿主显式承认。
    if (partial.allowWorkspaceSkills === true) {
      const root = partial.workspaceRoot;
      for (const meta of this.discovery.list(root)) {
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
          () => this.discovery.load(root, meta.name),
        );
        seen.add(meta.name);
      }
    }
    return { skillRegistry };
  }
}
export type { SkillStack } from "./skillStackAssembler/skillStack.ts";
