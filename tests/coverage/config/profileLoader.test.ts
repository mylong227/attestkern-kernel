/**
 * 域 B 覆盖补测：`ProfileLoader`（`config/profileLoader.ts`）。
 *
 * 覆盖：两级查找（项目级 / 用户级注入 home）、BOM、非法 JSON/顶层非对象/不可读、
 * `extends` 继承合并（子覆盖父）、父缺失、成环、过深，以及未指定 `userHome` 时的回落。
 *
 * 隔离：所有文件写在 `attestkern-cov-b-` 前缀的临时根下；用户级查找一律注入 `userHome`，
 * 不读真实 `~/.attestkern`。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test } from 'vitest';

import { ConfigError } from '../../../src/kernel/config/configError.ts';
import { ProfileLoader } from '../../../src/kernel/config/profileLoader.ts';

/** 每个用例独立的临时根（`attestkern-cov-b-` 前缀）。 */
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'attestkern-cov-b-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** 写一份 JSON 文件（自动建父目录；`bom` 为 true 时加 UTF-8 BOM）。 */
const writeJson = (file: string, value: unknown, bom = false): string => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${bom ? '\uFEFF' : ''}${JSON.stringify(value)}`, 'utf8');
  return file;
};

/** 断言抛出 `ConfigError` 且消息含 `needle`。 */
const assertConfigError = (run: () => unknown, needle: string): void => {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof ConfigError, `应抛 ConfigError，实际 ${String(error)}`);
    assert.ok(
      error.message.includes(needle),
      `错误消息应含「${needle}」，实际：${error.message}`,
    );
    return true;
  });
};

test('ProfileLoader.find：项目级优先于用户级，两级都查（用户级必须跟随注入 home）', () => {
  const loader = new ProfileLoader();
  const userHome = join(root, 'home');
  const projectDir = join(root, 'proj');
  const userProfile = writeJson(join(userHome, '.attestkern', 'profiles', 'dev.json'), {
    model: 'user-dev',
  });

  // 只有用户级：命中用户级（若实现硬读真实 home，这里会返回 undefined）
  assert.equal(loader.find(projectDir, 'dev', userHome), userProfile);

  // 项目级加入后压过用户级
  const projectProfile = writeJson(join(projectDir, 'profiles', 'dev.json'), { model: 'proj-dev' });
  assert.equal(loader.find(projectDir, 'dev', userHome), projectProfile);

  // 都不存在 ⇒ undefined
  assert.equal(loader.find(projectDir, 'absent', userHome), undefined);
});

test('ProfileLoader.find：未注入 userHome 时回落归属根（仍能按名字找到项目级）', () => {
  const loader = new ProfileLoader();
  const projectProfile = writeJson(join(root, 'proj', 'profiles', 'ci.json'), { model: 'm' });
  assert.equal(loader.find(join(root, 'proj'), 'ci'), projectProfile);
});

test('ProfileLoader.load：读取 + BOM + 键别名归一化', () => {
  const loader = new ProfileLoader();
  const file = writeJson(join(root, 'profiles', 'dev.json'), { max_steps: 3, model: 'm' }, true);
  assert.deepEqual(loader.load(file), { maxSteps: 3, model: 'm' });
});

test('ProfileLoader.load：不可读 / 非法 JSON / 顶层非对象 全部 fail-closed', () => {
  const loader = new ProfileLoader();
  assertConfigError(
    () => loader.load(join(root, 'missing.json')),
    '无法读取 profile 文件',
  );

  const broken = join(root, 'profiles', 'broken.json');
  mkdirSync(dirname(broken), { recursive: true });
  writeFileSync(broken, '{ not json', 'utf8');
  assertConfigError(() => loader.load(broken), '不是合法 JSON');

  // 目录路径：readFileSync 抛 EISDIR ⇒ 同样走「无法读取」分支
  assertConfigError(() => loader.load(dirname(broken)), '无法读取 profile 文件');

  const nullTop = join(root, 'profiles', 'null.json');
  mkdirSync(dirname(nullTop), { recursive: true });
  writeFileSync(nullTop, 'null', 'utf8');
  assertConfigError(() => loader.load(nullTop), '顶层应为对象');

  // 数组顶层：文档承诺「顶层非对象 → 抛错」，不得被 normalizeConfig 静默当空配置。
  const arrayTop = writeJson(join(root, 'profiles', 'array.json'), [1, 2]);
  assertConfigError(() => loader.load(arrayTop), '顶层应为对象');
  const emptyArrayTop = writeJson(join(root, 'profiles', 'empty-array.json'), []);
  assertConfigError(() => loader.load(emptyArrayTop), '顶层应为对象');
});

test('ProfileLoader.load：未知配置键在 profile 层同样 fail-closed（不静默忽略）', () => {
  const loader = new ProfileLoader();
  const file = writeJson(join(root, 'profiles', 'bad.json'), { nope: 1 });
  assertConfigError(() => loader.load(file), '未知配置项');
});

test('ProfileLoader.load：extends 继承——子覆盖父，未声明字段继承父值', () => {
  const loader = new ProfileLoader();
  const dir = join(root, 'profiles');
  writeJson(join(dir, 'base.json'), { model: 'base-model', maxSteps: 5, reasoning: 'high' });
  const child = writeJson(join(dir, 'dev.json'), {
    extends: 'base',
    maxSteps: 9,
    modelAdapter: 'mock',
  });
  assert.deepEqual(loader.load(child), {
    model: 'base-model',
    maxSteps: 9,
    reasoning: 'high',
    modelAdapter: 'mock',
    extends: 'base',
  });
});

test('ProfileLoader.load：父 profile 缺失 / 成环 / 过深 全部 fail-closed', () => {
  const loader = new ProfileLoader();
  const dir = join(root, 'profiles');

  const orphan = writeJson(join(dir, 'orphan.json'), { extends: 'nowhere' });
  assertConfigError(() => loader.load(orphan), '未找到');

  writeJson(join(dir, 'a.json'), { extends: 'b' });
  const b = writeJson(join(dir, 'b.json'), { extends: 'a' });
  assertConfigError(() => loader.load(b), '继承存在环');

  // 8 层以上：p0 → p1 → … → p7 即触发「过深」（visited 在解析父之前已达上限）
  for (let i = 0; i < 8; i += 1) {
    writeJson(join(dir, `p${String(i)}.json`), { extends: `p${String(i + 1)}` });
  }
  writeJson(join(dir, 'p8.json'), { model: 'deep' });
  assertConfigError(() => loader.load(join(dir, 'p0.json')), '继承链过深');
});
