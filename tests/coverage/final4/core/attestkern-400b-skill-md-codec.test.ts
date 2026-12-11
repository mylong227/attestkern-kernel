/**
 * 覆盖补收口（批次 400b）：`skill/skillMdCodec.ts` 残余分支。
 *
 * 基线（rows11）：2 语句 / 8 分支。补的是：YAML 解析失败后的**单行回退**路径全集——
 * 空行/注释跳过、name 走 fallbackName（及两级缺省）、空 frontmatter、非字符串 name、
 * 空 license/metadata。`yaml` 是直接依赖，缺依赖的 catch 分支用 v8 ignore 标注。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { SkillMdCodec } from '../../../../src/kernel/skill/skillMdCodec.ts';

/** 故意让 YAML 解析失败（未闭合 flow sequence），强制走单行回退。 */
const fallbackFrontmatter = (extraLines: readonly string[], nameLine?: string): string => {
  const header = [
    ...(nameLine === undefined ? [] : [nameLine]),
    'description: 回退描述',
    '# 注释行',
    '',
    ...extraLines,
    'broken: [',
  ];
  return ['---', ...header, '---', '正文'].join('\n');
};

test('parse 回退：跳过空行/注释，name 取 fallbackName，空 license/metadata 视为未设置', () => {
  const skill = SkillMdCodec.parse(fallbackFrontmatter(['license:', 'metadata:']), 'fallback-name');
  assert.equal(skill.name, 'fallback-name');
  assert.equal(skill.description, '回退描述');
  assert.equal(skill.instructions, '正文');
  assert.equal(skill.license, undefined);
  assert.equal(skill.metadata, undefined);
});

test('parse 回退：name 与 fallbackName 都缺 ⇒ fail-closed', () => {
  assert.throws(() => SkillMdCodec.parse(fallbackFrontmatter([])), /name\/description/u);
});

test('parse 回退：空 frontmatter 不造技能', () => {
  assert.throws(() => SkillMdCodec.parse('---\n---\n正文'), /名称|name/u);
});

test('parse YAML 路径：非字符串 name 回退到 fallbackName', () => {
  const skill = SkillMdCodec.parse('---\nname: 123\ndescription: 数字名\n---\n正文', 'fb');
  assert.equal(skill.name, 'fb');
  assert.equal(skill.description, '数字名');
});

test('parse YAML 路径：非字符串 name 且无 fallbackName ⇒ 回退单行解析', () => {
  const skill = SkillMdCodec.parse('---\nname: 123\ndescription: 数字名\n---\n正文');
  assert.equal(skill.name, '123');
  assert.equal(skill.description, '数字名');
});
