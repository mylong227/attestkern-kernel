import type { SkillRegistryPort } from '../../contracts/ports/skill/skillRegistryPort.ts';
import type { Skill } from '../../contracts/ports/skill/skill.ts';
import { McpError } from './mcpError.ts';
import { McpProtocol } from './mcpProtocol.ts';
import { KernelTexts } from '../../kernel/protocolsSupport.ts';

/**
 * MCP Skills 扩展处理器（从 `McpMethodService` 抽出，控制方法数预算）。
 *
 * 只做 `skills/list`（元数据）与 `skills/get`（含 instructions）；未注入后端时抛
 * `-32601`（正常路径下处理器根本不会注册）。
 */
export class McpSkillService {
  /**
   * @param skills 技能后端（可选）。
   */
  public constructor(private readonly skills: SkillRegistryPort | undefined) {}

  /**
   * 列举技能（不塞正文）。
   * @returns `{skills}`。
   */
  public list(): unknown {
    if (this.skills === undefined) {
      throw new McpError(
        McpProtocol.ERROR_METHOD_NOT_FOUND,
        KernelTexts.get('mcpMethodService.listSkills.error.1'),
      );
    }
    return { skills: this.skills.list().map((skill) => McpSkillService.descriptor(skill)) };
  }

  /**
   * 获取技能（含 instructions）。
   * @param params `{name}`。
   * @returns 技能描述。
   */
  public get(params: Record<string, unknown>): unknown {
    const name = params['name'];
    if (typeof name !== 'string' || name === '') {
      throw new McpError(
        McpProtocol.ERROR_INVALID_PARAMS,
        KernelTexts.get('mcpMethodService.getSkill.error.1'),
      );
    }
    const skill = this.skills?.get(name);
    if (skill === undefined) {
      throw new McpError(
        McpProtocol.ERROR_INVALID_PARAMS,
        KernelTexts.get('mcpMethodService.getSkill.error.2', { arg0: name }),
      );
    }
    return { ...McpSkillService.descriptor(skill), instructions: skill.instructions };
  }

  private static descriptor(skill: Skill): Record<string, unknown> {
    return {
      name: skill.name,
      description: skill.description,
      ...(skill.tags !== undefined ? { tags: skill.tags } : {}),
      ...(skill.license !== undefined ? { license: skill.license } : {}),
      ...(skill.compatibility !== undefined ? { compatibility: skill.compatibility } : {}),
      ...(skill.metadata !== undefined ? { metadata: skill.metadata } : {}),
      ...(skill.allowedTools !== undefined ? { allowedTools: skill.allowedTools } : {}),
    };
  }
}
