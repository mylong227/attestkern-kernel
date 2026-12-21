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
    const discovery = new SkillMdDiscovery(false);
    assert.deepEqual(discovery.discover(root), []);
    assert.deepEqual(discovery.list(root), []);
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

    const discovery = new SkillMdDiscovery(false);
    const discovered = discovery.discover(root);
    assert.deepEqual(
      discovered.map((entry) => entry.name).sort(),
      ['alpha', 'beta'],
    );
    assert.equal(discovered.find((entry) => entry.name === 'alpha')?.description, 'first');

    const metadata = discovery.list(root);
    const alpha = metadata.find((entry) => entry.name === 'alpha');
    assert.equal(alpha?.trust, 'workspace');
    assert.ok(alpha?.file.endsWith(join('alpha', 'SKILL.md')));
    assert.deepEqual(alpha?.tags, ['a', 'b']);

    // load 命中优先目录；未知名/解析失败都返回 undefined。
    assert.equal(discovery.load(root, 'alpha')?.description, 'first');
    assert.equal(discovery.load(root, 'beta')?.instructions, 'beta instructions');
    assert.equal(discovery.load(root, 'missing'), undefined);
    assert.equal(discovery.load(root, 'broken'), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('只访问获准的目录，注入的读取器独立于真实文件系统', () => {
  const visited: string[] = [];
  const root = 'workspace';
  const file = join(root, '.claude', 'skills', 'local', 'SKILL.md');
  const discovery = new SkillMdDiscovery(false, {
    readdirSync: (path) => {
      visited.push(path);
      return [{ name: 'local', isDirectory: () => true }];
    },
    statSync: () => ({ isFile: () => true }),
    existsSync: (path) => path === file,
    readFileSync: (path) => {
      assert.equal(path, file);
      return skillMdOf('local', 'virtual');
    },
  });
  assert.equal(discovery.list(root)[0]?.file, file);
  assert.deepEqual(visited, [join(root, '.attestkern', 'skills'), join(root, '.claude', 'skills')]);
  assert.equal(discovery.load(root, 'local')?.description, 'virtual');
});

test('.agents/skills 按实例显式启用，交错扫描和加载互不影响', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-d-'));
  try {
    writeSkill(root, join('.agents', 'skills'), 'gamma', 'agents skill');
    writeSkill(root, join('.attestkern', 'skills'), 'alpha', 'first');

    const disabled = new SkillMdDiscovery(false);
    const enabled = new SkillMdDiscovery(true);
    assert.deepEqual(disabled.discover(root).map((entry) => entry.name), ['alpha']);
    assert.deepEqual(enabled.discover(root).map((entry) => entry.name).sort(), ['alpha', 'gamma']);
    assert.equal(disabled.load(root, 'gamma'), undefined);
    assert.equal(enabled.load(root, 'gamma')?.description, 'agents skill');
    assert.deepEqual(disabled.list(root).map((entry) => entry.name), ['alpha']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
