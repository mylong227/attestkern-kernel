import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, test } from 'vitest';
import { selfVerifyCommandDetector as detector } from '../../src/kernel/adapters/tool/verify/selfVerifyCommandDetector.ts';
import { SelfVerifyPolicy } from '../../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts';

const roots: string[] = [];
const fixture = async (files: Readonly<Record<string, string>>) => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-plan-'));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
  return root;
};
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const manifest = (packageManager?: string) =>
  JSON.stringify({ scripts: { test: 'PRIVATE_SCRIPT_FROM_PACKAGE' }, packageManager });

test('只读计划按最近包选择管理器，跨包分别建议，同包合并，Python/Rust 独立识别', async () => {
  const root = await fixture({
    'package.json': manifest('pnpm@9.0.0'), 'pnpm-lock.yaml': '',
    'packages/a/package.json': manifest(), 'packages/a/src/one.ts': '',
    'packages/b/package.json': manifest(), 'packages/b/package-lock.json': '',
    'packages/c/package.json': manifest(), 'packages/c/yarn.lock': '',
    'tools/python/tests/test_one.py': '', 'tools/crate/Cargo.toml': '[package]',
  });
  const one = detector.plan(root, ['packages/a/src/one.ts']);
  assert.deepEqual(one, {
    schemaVersion: 1, gaps: [{ path: 'packages/a/src/one.ts', reason: 'shared-input' }],
    checks: [{ directory: 'packages/a', command: 'pnpm test', source: 'detected',
      authorization: 'required', paths: ['packages/a/src/one.ts'] }],
  });
  const result = detector.plan(root, [
    'packages/a/src/one.ts', 'packages\\a\\src\\two.tsx', './packages/a/src/one.ts',
    'packages/b/src/index.js', 'packages/c/index.cjs', 'tools/python/src/app.py', 'tools/crate/src/lib.rs',
  ]);
  assert.deepEqual(result.gaps, [
    'packages/a/src/one.ts', 'packages/a/src/two.tsx', 'packages/b/src/index.js', 'packages/c/index.cjs',
  ].map(path => ({ path, reason: 'shared-input' })));
  assert.deepEqual(result.checks[0]?.paths, ['packages/a/src/one.ts', 'packages/a/src/two.tsx']);
  assert.deepEqual(result.checks.map(check => [check.directory, check.command]), [
    ['packages/a', 'pnpm test'], ['packages/b', 'npm test'], ['packages/c', 'yarn test'],
    ['tools/python', 'pytest -q'], ['tools/crate', 'cargo test'],
  ]);
  assert.ok(!JSON.stringify(result).includes('PRIVATE_SCRIPT'));
});

test('改动普通名称的被依赖包时，保留本包建议并声明未核实下游影响', async () => {
  for (const directory of ['packages', 'modules']) {
    const root = await fixture({
      'package.json': JSON.stringify(directory === 'packages' ? {} : { workspaces: ['modules/*'] }),
      [directory + '/core/package.json']: JSON.stringify({ name: 'core', scripts: { test: 'test' } }),
      [directory + '/web/package.json']: JSON.stringify({ name: 'web', dependencies: { core: 'workspace:*' } }),
    });
    const path = directory + '/core/src/x.ts';
    const plan = detector.plan(root, [path]);
    assert.deepEqual(plan.gaps, [{ path, reason: 'shared-input' }]);
    assert.deepEqual(plan.checks.map(check => check.directory), [directory + '/core']);
  }
});

test('Maven 和 Gradle 同目录时拒绝任意选用，显式命令仍由宿主授权', async () => {
  for (const file of ['build.gradle', 'build.gradle.kts']) {
    const root = await fixture({ 'pom.xml': '', [file]: '' });
    const paths = ['src/Main.java', 'src/Other.kt'];
    const plan = detector.plan(root, paths);
    assert.deepEqual(plan.gaps, paths.map(path => ({ path, reason: 'manager-conflict' })));
    assert.deepEqual(plan.checks, []);
    assert.equal(SelfVerifyPolicy.forWorkspace(root), undefined);
    assert.equal(SelfVerifyPolicy.forWorkspace(root, { command: 'trusted' })?.command, 'trusted');
    assert.deepEqual(detector.plan(root, paths, 'trusted').checks, [
      { directory: '.', command: 'trusted', source: 'configured', authorization: 'required', paths },
    ]);
  }
});

test('已有自动探测入口不切换工具链，未授权的管理器、锁冲突不会回落执行其他命令', async () => {
  for (const [files, expected] of [
    [{ 'package.json': manifest('pnpm@9.1.0') }, 'pnpm test'],
    [{ 'package.json': manifest(), 'yarn.lock': '' }, 'yarn test'],
    [{ 'package.json': manifest('npm@11'), 'yarn.lock': '' }, 'manager-conflict'],
    [{ 'package.json': manifest(), 'package-lock.json': '', 'pnpm-lock.yaml': '' }, 'manager-conflict'],
    [{ 'package.json': manifest('other@2') }, 'unsupported-manager'],
    [{ 'package.json': manifest(), 'bun.lock': '' }, 'unsupported-manager'],
  ] as const) {
    const root = await fixture({ ...files, 'Cargo.toml': '' });
    assert.equal(detector.detect(root), undefined);
    assert.equal(SelfVerifyPolicy.forWorkspace(root), undefined);
    assert.equal(SelfVerifyPolicy.forWorkspace(root, { command: 'trusted' })?.command, 'trusted');
    const plan = detector.plan(root, ['index.ts']);
    assert.equal(plan.checks[0]?.command ?? plan.gaps[0]?.reason, expected);
    assert.equal(plan.checks.length + plan.gaps.length, 1);
  }
  const npm = await fixture({ 'package.json': manifest('npm@11'), 'npm-shrinkwrap.json': '' });
  assert.equal(detector.detect(npm), 'npm test');
});

test('无独立锁的子包声明与继承锁不一致时拒绝，不在没有脚本的锁目录借用上级入口', async () => {
  const root = await fixture({
    'package.json': manifest(), 'pnpm-lock.yaml': '',
    'member/package.json': manifest('yarn@4'), 'orphan/yarn.lock': '',
  });
  const plan = detector.plan(root, ['member/x.ts', 'orphan/x.js']);
  assert.deepEqual(plan.checks, []);
  assert.deepEqual(plan.gaps.map(gap => gap.reason), ['manager-conflict', 'no-test-command']);
});

test('共享输入明确保留缺口，缺脚本或失败的证据不借用父级脚本', async () => {
  const root = await fixture({
    'package.json': manifest(), 'empty/package.json': '{}', 'bad/package.json': '{',
    'shared/package.json': manifest(), 'huge/package.json': manifest() + ' '.repeat(256 * 1024),
  });
  const plan = detector.plan(root, [
    'package-lock.json', 'tsconfig.base.json', 'shared/index.ts', 'empty/x.ts',
    'bad/x.ts', 'huge/x.ts', 'src/main.py', 'README.md',
  ]);
  assert.deepEqual(plan.checks.map(check => check.directory), ['shared']);
  assert.deepEqual(plan.gaps.map(gap => gap.reason), [
    'shared-input', 'shared-input', 'shared-input', 'no-test-command',
    'invalid-manifest', 'unreadable-evidence', 'no-test-command', 'unsupported-file',
  ]);
  assert.equal(detector.plan(root, []).gaps[0]?.reason, 'no-inputs');
  assert.equal(detector.plan(root, Array(129).fill('a.ts')).gaps[0]?.reason, 'input-limit');
  assert.equal(detector.plan(join(root, 'absent'), ['a.ts']).gaps[0]?.reason, 'workspace-unavailable');
});

test('越界、目录链接、证据硬链接及危险输入逐个拒绝，可信命令亦不能越界', async () => {
  const root = await fixture({ 'package.json': manifest() });
  const outside = await fixture({ 'package.json': manifest('pnpm@8') });
  await symlink(outside, join(root, 'escape'), 'junction');
  await mkdir(join(root, 'linked'));
  await link(join(outside, 'package.json'), join(root, 'linked', 'package.json'));
  const paths = ['../escape/file.ts', 'a/../b.ts', join(outside, 'file.ts'), 'C:\\abs.ts',
    '\\\\host\\a.ts', 'escape/nested/a.ts', '.git/config', '\0', 'a:b.ts', 'a/'.repeat(33) + 'b.ts'];
  for (const explicit of [undefined, 'host test']) {
    const result = detector.plan(root, paths, explicit);
    assert.deepEqual(result.checks, []);
    assert.equal(result.gaps.length, paths.length);
    assert.ok(result.gaps.every(gap => gap.reason === 'unsafe-path'));
    assert.ok(!JSON.stringify(result).includes(outside));
  }
  assert.equal(detector.plan(root, ['linked/file.ts']).gaps[0]?.reason, 'unreadable-evidence');
  assert.equal(detector.detect(join(root, 'linked')), undefined);
});
