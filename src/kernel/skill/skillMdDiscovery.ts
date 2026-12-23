import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { SkillEntry } from '../../contracts/ports/skill/skillEntry.ts';
import type { SkillMdFiles } from './skillMdDiscovery/skillMdFiles.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { log } from '../util/api/logging.ts';
import { SkillMdCodec } from './skillMdCodec.ts';
import type { SkillMetadata } from "./skillMdDiscovery/skillMetadata.ts";
export type { SkillMetadata } from "./skillMdDiscovery/skillMetadata.ts";

/**
 * `SKILL.md` 工作区发现（INT-04，2026-10-21）。
 *
 * 此前技能只能经配置文件内联或 CLI `--skills <file>` 进入，工作区里放好的
 * `.attestkern/skills/<name>/SKILL.md`（以及外部工具兼容的 `.claude/skills`）
 * 永远不会被读到——「SKILL.md 可移植」只完成了导入通道，没完成自动发现。
 *
 * 2026-10-22 起支持 `.agents/skills`（跨工具 Agent Skills 约定），但**默认关闭**：
 * 工作区技能会注入系统提示，`.agents` 是新增攻击面；需显式 `ATTESTKERN_AGENTS_SKILLS=1` 才扫描。
 * 扫描优先级 `.attestkern` > `.claude` > `.agents`，同名只保留先扫到的。
 *
 * 口径：
 *  - 只扫**直接子目录**，每个子目录读 `SKILL.md`；文件不存在/解析失败**跳过并告警**，不阻断启动；
 *  - 显式配置/CLI 的同名技能优先（由调用方合并时去重）；
 *  - 目录不存在是正常情况（零 IO 成本、零行为变更）。
 */
export class SkillMdDiscovery {
  private readonly directories: readonly string[];

  /** 发现和延迟加载共享同一组启动时授权的目录。 */
  public constructor(
    includeAgents: boolean,
    private readonly files: SkillMdFiles = { existsSync, readdirSync, readFileSync, statSync },
  ) {
    const directories = [join('.attestkern', 'skills'), join('.claude', 'skills')];
    if (includeAgents) directories.push(join('.agents', 'skills'));
    this.directories = directories;
  }

  /**
   * 阶段一：只列元数据（不含正文 instructions）。
   *
   * 扫描时解析文件，注册表只保留元数据，实际选中时通过 {@link load} 重新取正文。
   * @param workspaceRoot 工作区根。
   * @returns 元数据数组（含来源文件与 trust 档）。
   */
  public list(workspaceRoot: string): SkillMetadata[] {
    return this.discover(workspaceRoot).map((skill) => ({
      name: skill.name,
      description: skill.description,
      ...(skill.tags !== undefined ? { tags: skill.tags } : {}),
      trust: 'workspace',
      file: this.findFile(workspaceRoot, skill.name) ?? '',
    }));
  }

  /**
   * 阶段二：按名加载正文。
   * @param workspaceRoot 工作区根。
   * @param name 技能名。
   * @returns 完整技能；找不到时 undefined。
   */
  public load(workspaceRoot: string, name: string): SkillEntry | undefined {
    const file = this.findFile(workspaceRoot, name);
    if (file === undefined) return undefined;
    try {
      return SkillMdCodec.parse(this.files.readFileSync(file, 'utf8'), name, 'workspace');
    } catch (error) {
      log.warn('skill.discovery.parse_failed', {
        file,
        error: ErrorMessage.of(error),
      });
      return undefined;
    }
  }

  /**
   * 找技能文件（按扫描优先级）。
   * @param workspaceRoot 工作区根。
   * @param name 技能名。
   * @returns 绝对路径；不存在时 undefined。
   */
  private findFile(workspaceRoot: string, name: string): string | undefined {
    for (const relative of this.directories) {
      const file = join(workspaceRoot, relative, name, 'SKILL.md');
      if (this.files.existsSync(file)) return file;
    }
    return undefined;
  }

  /**
   * 发现工作区内的 SKILL.md 技能。
   * @param workspaceRoot 工作区根目录。
   * @returns 解析出的技能条目（可能为空；同名只保留首次出现）。
   */
  public discover(workspaceRoot: string): SkillEntry[] {
    const found = new Map<string, SkillEntry>();
    for (const relative of this.directories) {
      for (const entry of this.scan(join(workspaceRoot, relative))) {
        if (!found.has(entry.name)) found.set(entry.name, entry);
      }
    }
    return [...found.values()];
  }

  /**
   * 扫描一个技能根目录下的直接子目录。
   * @param root 技能根目录（不存在时返回空）。
   * @returns 解析出的技能条目。
   */
  private scan(root: string): SkillEntry[] {
    let names: string[];
    try {
      names = this.files.readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
    } catch {
      // 目录不存在/不可读：正常情况，不当作错误。
      return [];
    }
    const out: SkillEntry[] = [];
    for (const name of names) {
      const file = join(root, name, 'SKILL.md');
      try {
        if (!this.files.existsSync(file) || !this.files.statSync(file).isFile()) continue;
        out.push(SkillMdCodec.parse(this.files.readFileSync(file, 'utf8'), name));
      } catch (error) {
        log.warn('skill.discovery.parse_failed', {
          file,
          error: ErrorMessage.of(error),
        });
      }
    }
    return out;
  }
}
