/**
 * 覆盖率补测（域 D / skill）：`SkillMdDiscovery`。
 *
 * 覆盖目标：三档扫描目录的优先级与 opt-in（`.agents` 需 ATTESTKERN_AGENTS_SKILLS=1）、
 * 同名只留首次、坏文件跳过并告警、非目录/无 SKILL.md/非文件的子项跳过、
 * 两阶段 API（list 只出元数据 / load 按名取正文）与解析失败返回 undefined。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { ENV } from '../../../src/kernel/config/kernelEnv.ts';
import { SkillMdDiscovery } from '../../../src/kernel/skill/skillMdDiscovery.ts';

/** 一份合法的 SKILL.md 文本。 */
const skillMdOf = (name: string, description: string): string =>
  ['---', `name: ${name}`, `description: ${description}`, 'tags: [a, b]', '---', '', `${name} instructions`, ''].join('\n');

/** 在目录下写一个技能子目录（含 SKILL.md）。 */
const writeSkill = (root: string, relative: string, name: string, description: string): void => {
  const dir = join(root, relative, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), skillMdOf(name, description), 'utf8');
};

test('目录不存在是正常情况：discover 为空、list 为空', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-d-'));
  try {
    assert.deepEqual(SkillMdDiscovery.discover(root), []);
    assert.deepEqual(SkillMdDiscovery.list(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('两档默认目录：解析成功入列，同名只留 .attestkern，坏文件与空目录跳过', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-d-'));
  try {
    writeSkill(root, join('.attestkern', 'skills'), 'alpha', 'first');
    writeSkill(root, join('.claude', 'skills'), 'alpha', 'should-not-win');
    writeSkill(root, join('.claude', 'skills'), 'beta', 'beta skill');
    // 坏文件：无 frontmatter ⇒ 跳过并告警。
    const brokenDir = join(root, '.attestkern', 'skills', 'broken');
    mkdirSync(brokenDir, { recursive: true });
    writeFileSync(join(brokenDir, 'SKILL.md'), 'no frontmatter here', 'utf8');
    // 无 SKILL.md 的子目录跳过。
    mkdirSync(join(root, '.attestkern', 'skills', 'empty-dir'), { recursive: true });
    // SKILL.md 本身是目录 ⇒ statSync().isFile() 为 false，跳过。
    mkdirSync(join(root, '.attestkern', 'skills', 'weird', 'SKILL.md'), { recursive: true });

    const discovered = SkillMdDiscovery.discover(root);
    assert.deepEqual(
      discovered.map((entry) => entry.name).sort(),
      ['alpha', 'beta'],
    );
    assert.equal(discovered.find((entry) => entry.name === 'alpha')?.description, 'first');

    const metadata = SkillMdDiscovery.list(root);
    const alpha = metadata.find((entry) => entry.name === 'alpha');
    assert.equal(alpha?.trust, 'workspace');
    assert.ok(alpha?.file.endsWith(join('alpha', 'SKILL.md')));
    assert.deepEqual(alpha?.tags, ['a', 'b']);

    // load 命中优先目录；未知名/解析失败都返回 undefined。
    assert.equal(SkillMdDiscovery.load(root, 'alpha')?.description, 'first');
    assert.equal(SkillMdDiscovery.load(root, 'beta')?.instructions, 'beta instructions');
    assert.equal(SkillMdDiscovery.load(root, 'missing'), undefined);
    assert.equal(SkillMdDiscovery.load(root, 'broken'), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('.agents/skills 默认关闭，ATTESTKERN_AGENTS_SKILLS=1 才扫描', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-d-'));
  const previous = process.env[ENV.agentsSkills];
  try {
    writeSkill(root, join('.agents', 'skills'), 'gamma', 'agents skill');
    writeSkill(root, join('.attestkern', 'skills'), 'alpha', 'first');

    delete process.env[ENV.agentsSkills];
    assert.deepEqual(
      SkillMdDiscovery.discover(root).map((entry) => entry.name),
      ['alpha'],
    );
    assert.equal(SkillMdDiscovery.load(root, 'gamma'), undefined);

    process.env[ENV.agentsSkills] = '1';
    assert.deepEqual(
      SkillMdDiscovery.discover(root).map((entry) => entry.name).sort(),
      ['alpha', 'gamma'],
    );
    assert.equal(SkillMdDiscovery.load(root, 'gamma')?.description, 'agents skill');
  } finally {
    if (previous === undefined) delete process.env[ENV.agentsSkills];
    else process.env[ENV.agentsSkills] = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
