import { createRequire } from 'node:module';
import type { SkillEntry } from '../../contracts/ports/skill/skillEntry.ts';
import type { YamlParse } from "./skillMdCodec/yamlParse.ts";
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * `SKILL.md` 编解码（INT-04，2026-10-20）。
 *
 * 形态：YAML frontmatter（name/description/tags）+ Markdown 正文（instructions）。
 * 优先用可选 `yaml` 解析完整 YAML；缺失时回退单行解析。两条路径都校验
 * name/description/正文，缺字段 fail-closed。
 */
export class SkillMdCodec {
  /**
   * 解析 `SKILL.md` 文本。
   * @param text 文件内容。
   * @param fallbackName 缺省技能名（通常取文件名/目录名）。
   * @returns 技能条目。
   * @throws Error frontmatter 缺失/字段非法时抛出（fail-closed）。
   */
  public static parse(
    text: string,
    fallbackName?: string,
    trust: 'bundled' | 'workspace' = 'workspace',
  ): SkillEntry {
    const normalized = text.replace(/^\uFEFF/, '');
    const viaMatter = SkillMdCodec.fromMatter(normalized, fallbackName, trust);
    if (viaMatter !== undefined) return viaMatter;
    if (!normalized.startsWith('---')) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `SKILL.md 缺少 frontmatter（首行必须是 ---）`);
    }
    const end = normalized.indexOf('\n---', 3);
    if (end < 0) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `SKILL.md frontmatter 未闭合（缺少结束的 ---）`);
    }
    const header = normalized.slice(3, end).trim();
    const body = normalized
      .slice(end + 4)
      .replace(/^\r?\n/, '')
      .trim();
    const fields = new Map<string, string>();
    for (const line of header.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed === '' || trimmed.startsWith('#')) continue;
      const at = trimmed.indexOf(':');
      if (at <= 0) {
        throw new AttestError(ErrorCode.INTERNAL_ERROR, `SKILL.md frontmatter 无法解析：${String(trimmed)}`);
      }
      fields.set(trimmed.slice(0, at).trim(), trimmed.slice(at + 1).trim());
    }
    const name = (fields.get('name') ?? fallbackName ?? '').trim();
    const description = (fields.get('description') ?? '').trim();
    if (name === '' || description === '' || body === '') {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `SKILL.md 需要非空 name/description 与正文 instructions`);
    }
    const tags = SkillMdCodec.tagsOf(fields.get('tags'));
    const resources = SkillMdCodec.tagsOf(fields.get('resources'));
    const exclusive = fields.get('exclusive') === 'true';
    const license = SkillMdCodec.optionalText(fields.get('license'));
    const compatibility = SkillMdCodec.optionalText(fields.get('compatibility'));
    const allowedTools = SkillMdCodec.tagsOf(fields.get('allowed-tools'));
    const metadata = SkillMdCodec.metadataOfText(fields.get('metadata'));
    return {
      name,
      description,
      instructions: body,
      trust,
      ...(tags.length > 0 ? { tags } : {}),
      ...(resources.length > 0 ? { resources } : {}),
      ...(exclusive ? { exclusive } : {}),
      ...(license !== undefined ? { license } : {}),
      ...(compatibility !== undefined ? { compatibility } : {}),
      ...(metadata !== undefined ? { metadata } : {}),
      ...(allowedTools.length > 0 ? { allowedTools } : {}),
    };
  }

  /**
   * 用可选 `yaml` 解析 YAML frontmatter；缺失/失败/字段不全时返回 undefined。
   * @param text 规范化文本。
   * @param fallbackName 缺省技能名。
   * @returns 技能条目或 undefined。
   */
  private static fromMatter(
    text: string,
    fallbackName: string | undefined,
    trust: 'bundled' | 'workspace',
  ): SkillEntry | undefined {
    const parse = SkillMdCodec.yamlParser();
    if (parse === undefined || !text.startsWith('---')) return undefined;
    const end = text.indexOf('\n---', 3);
    if (end < 0) return undefined;
    const header = text.slice(3, end).trim();
    const instructions = text
      .slice(end + 4)
      .replace(/^\r?\n/, '')
      .trim();
    if (header === '') return undefined;
    try {
      const data = parse(header);
      if (typeof data !== 'object' || data === null || Array.isArray(data)) return undefined;
      const record = data as Record<string, unknown>;
      const name =
        typeof record['name'] === 'string' ? record['name'].trim() : (fallbackName ?? '');
      const description =
        typeof record['description'] === 'string' ? record['description'].trim() : '';
      if (name === '' || description === '' || instructions === '') return undefined;
      const tags = SkillMdCodec.tagsOfValue(record['tags']);
      const resources = SkillMdCodec.tagsOfValue(record['resources']);
      const exclusive = record['exclusive'] === true;
      const license = SkillMdCodec.optionalTextValue(record['license']);
      const compatibility = SkillMdCodec.optionalTextValue(record['compatibility']);
      const metadata = SkillMdCodec.metadataOfValue(record['metadata']);
      const allowedTools = SkillMdCodec.tagsOfValue(record['allowed-tools']);
      return {
        name,
        description,
        instructions,
        trust,
        ...(tags.length > 0 ? { tags } : {}),
        ...(resources.length > 0 ? { resources } : {}),
        ...(exclusive ? { exclusive } : {}),
        ...(license !== undefined ? { license } : {}),
        ...(compatibility !== undefined ? { compatibility } : {}),
        ...(metadata !== undefined ? { metadata } : {}),
        ...(allowedTools.length > 0 ? { allowedTools } : {}),
      };
    } catch {
      return undefined;
    }
  }

  /**
   * 同步加载可选 `yaml`（CLI 的 `--skills` 是同步路径）。
   * @returns 解析函数；未安装时为 undefined。
   */
  private static yamlParser(): YamlParse | undefined {
    try {
      const require = createRequire(import.meta.url);
      const mod = require('yaml') as { parse: YamlParse };
      return (input: string) => mod.parse(input);
    /* v8 ignore next 4 */
    } catch {
      // `yaml` 是直接依赖（package.json dependencies）；仅裁剪安装/打包漏依赖时才会失败。
      return undefined;
    }
  }

  /**
   * 解析 tags 的 YAML 值（数组或字符串）。
   * @param raw 原始值。
   * @returns tags。
   */
  private static tagsOfValue(raw: unknown): string[] {
    if (Array.isArray(raw)) {
      return [
        ...new Set(
          raw.filter((item): item is string => typeof item === 'string').map((item) => item.trim()),
        ),
      ].filter((item) => item !== '');
    }
    return typeof raw === 'string' ? SkillMdCodec.tagsOf(raw) : [];
  }

  /**
   * 序列化为 `SKILL.md` 文本。
   * @param skill 技能条目。
   * @returns frontmatter + 正文。
   */
  public static serialize(skill: SkillEntry): string {
    const lines = ['---', `name: ${skill.name}`, `description: ${skill.description}`];
    if (skill.tags !== undefined && skill.tags.length > 0) {
      lines.push(`tags: [${skill.tags.join(', ')}]`);
    }
    if (skill.resources !== undefined && skill.resources.length > 0) {
      lines.push(`resources: [${skill.resources.join(', ')}]`);
    }
    if (skill.exclusive === true) {
      lines.push('exclusive: true');
    }
    if (skill.license !== undefined) {
      lines.push(`license: ${skill.license}`);
    }
    if (skill.compatibility !== undefined) {
      lines.push(`compatibility: ${JSON.stringify(skill.compatibility)}`);
    }
    if (skill.metadata !== undefined && Object.keys(skill.metadata).length > 0) {
      lines.push(`metadata: ${JSON.stringify(skill.metadata)}`);
    }
    if (skill.allowedTools !== undefined && skill.allowedTools.length > 0) {
      lines.push(`allowed-tools: [${skill.allowedTools.join(', ')}]`);
    }
    lines.push('---', '', skill.instructions.trim(), '');
    return lines.join('\n');
  }

  /**
   * 解析可选文本字段（空串视为未设置）。
   * @param raw 原始文本。
   * @returns 去空白后的文本或 undefined。
   */
  private static optionalText(raw: string | undefined): string | undefined {
    if (raw === undefined) return undefined;
    const trimmed = raw.trim();
    return trimmed === '' ? undefined : trimmed;
  }

  /**
   * 解析可选文本 YAML 值（非字符串视为未设置）。
   * @param raw 原始值。
   * @returns 文本或 undefined。
   */
  private static optionalTextValue(raw: unknown): string | undefined {
    return typeof raw === 'string' ? SkillMdCodec.optionalText(raw) : undefined;
  }

  /**
   * 解析 metadata 映射（只保留字符串值；非对象/无有效项返回 undefined）。
   * @param raw YAML 值。
   * @returns 只读字符串映射或 undefined。
   */
  private static metadataOfValue(raw: unknown): Readonly<Record<string, string>> | undefined {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof value === 'string') out[key] = value;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }

  /**
   * 解析 fallback 路径里的 metadata（JSON 对象文本）。
   * @param raw frontmatter 行内文本。
   * @returns 只读字符串映射或 undefined。
   */
  private static metadataOfText(raw: string | undefined): Readonly<Record<string, string>> | undefined {
    if (raw === undefined || raw.trim() === '') return undefined;
    try {
      return SkillMdCodec.metadataOfValue(JSON.parse(raw));
    } catch {
      return undefined;
    }
  }

  /**
   * 解析 tags 字段。
   * @param raw 原始值（`[a, b]` 或 `a,b`）。
   * @returns 去空、去重的 tags。
   */
  private static tagsOf(raw: string | undefined): string[] {
    if (raw === undefined || raw.trim() === '') return [];
    const inner = raw.trim().replace(/^\[/, '').replace(/\]$/, '');
    const tags = inner
      .split(',')
      .map((tag) => tag.trim().replace(/^["']|["']$/g, ''))
      .filter((tag) => tag !== '');
    return [...new Set(tags)];
  }
}
