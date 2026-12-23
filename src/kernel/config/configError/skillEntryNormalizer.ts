import type { SkillEntry } from "../../../contracts/ports/skill/skillEntry.ts";
import { ConfigFieldGuard } from "./configFieldGuard.ts";
import { ConfigError } from "../../../contracts/errors/configError.ts";
import { SkillManifestGuard } from "./skillManifestGuard.ts";
import type { SkillManifestLoad } from "./skillManifestLoad.ts";
import { log } from "../../util/api/logging.ts";

/**
 * 技能清单归一化 + 验签接线（R4/p09-5）。
 *
 * 从 `ConfigValidation` 拆出（原类已到上帝类阈值）：本类只负责一件事——把任意来源的
 * 技能清单（配置文件 `skills` 字段 / `--skills` 文件 / 签名包）校验并归一化成
 * `SkillEntry[]`，同时把「签名是否验过」如实交给调用方。
 *
 * 规则：技能会**注入系统提示**，故每条技能都要求 `name`/`description`/`instructions`
 * 三件齐全且非空；同一来源内重名直接拒绝（装配期报错点离配置文件太远）。
 */
export class SkillEntryNormalizer {
  // 纯静态类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 归一化技能清单（内联配置值：签名包照样验签，但未签名不告警——行内清单不是分发单元）。
   * @param raw 原始值（数组 / `{skills:[...]}` / 签名包）。
   * @param source 诊断用的来源标识。
   * @returns 规范化技能子集（`tags` 缺省不写入；未声明的运行时字段一律丢弃）。
   * @throws ConfigError 结构/字段/重名/验签任一不合法。
   */
  public static normalizeEntries(raw: unknown, source: string): readonly SkillEntry[] {
    return SkillEntryNormalizer.normalizeList(
      SkillManifestGuard.classify(raw, source).skills,
      source,
    );
  }

  /**
   * 归一化技能包并**如实**给出验签状态（`--skills` 加载点用它）。
   * @param raw 原始值（数组 / `{skills:[...]}` / 签名包）。
   * @param source 诊断用的来源标识。
   * @returns 规范化技能清单 + 验签状态。
   * @throws ConfigError 结构/字段/重名/验签任一不合法。
   */
  public static normalizePackage(raw: unknown, source: string): SkillManifestLoad {
    const classified = SkillManifestGuard.classify(raw, source);
    if (classified.signature === 'unverified') {
      log.warn('skill.manifest.unverified', {
        source: String(source),
        note: '技能清单未签名：来源未被证明，按 unverified 加载（签名包需配可信公钥并通过验签）',
      });
    }
    return {
      skills: SkillEntryNormalizer.normalizeList(classified.skills, source),
      signature: classified.signature,
    };
  }

  /**
   * 清单归一化（两个入口的共同体）。
   * @param raw 技能清单原文（数组 / `{skills:[...]}`）。
   * @param source 诊断用的来源标识。
   * @returns 规范化技能子集。
   * @throws ConfigError 结构/字段/重名任一不合法。
   */
  private static normalizeList(raw: unknown, source: string): readonly SkillEntry[] {
    const list =
      raw !== null && typeof raw === 'object' && !Array.isArray(raw) && 'skills' in raw
        ? (raw as { skills?: unknown }).skills
        : raw;
    if (list === undefined) {
      return [];
    }
    if (!Array.isArray(list)) {
      throw new ConfigError(
        `${String(source)}: skills 必须是数组（每项含 name/description/instructions，可选 tags）`,
      );
    }
    const out: SkillEntry[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < list.length; i += 1) {
      const entry = list[i];
      const where = `${source}: skills[${i}]`;
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new ConfigError(`${String(where)} 必须是对象（含 name/description/instructions）`);
      }
      const obj = entry as Record<string, unknown>;
      const name = ConfigFieldGuard.requiredText(obj['name'], `${where}.name`);
      const description = ConfigFieldGuard.requiredText(obj['description'], `${where}.description`);
      const instructions = ConfigFieldGuard.requiredText(obj['instructions'], `${where}.instructions`);
      const tags = ConfigFieldGuard.readTags(obj['tags'], `${where}.tags`);
      const resources = ConfigFieldGuard.readTextArray(obj['resources'], `${where}.resources`);
      const exclusive = obj['exclusive'];
      if (exclusive !== undefined && typeof exclusive !== 'boolean') {
        throw new ConfigError(`${String(where)}.exclusive 必须是布尔值`);
      }
      if (seen.has(name)) {
        throw new ConfigError(`${String(source)}: 技能重名 "${String(name)}"（同一来源内不允许重复定义）`);
      }
      seen.add(name);
      out.push({
        name,
        description,
        instructions,
        ...(tags !== undefined ? { tags } : {}),
        ...(resources !== undefined ? { resources } : {}),
        ...(exclusive !== undefined ? { exclusive } : {}),
      });
    }
    return out;
  }
}
