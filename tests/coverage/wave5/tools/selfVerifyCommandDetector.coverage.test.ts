/**
 * 覆盖补测：`adapters/tool/verify/selfVerifyCommandDetector.ts`（由证据文件推断测试命令）。
 *
 * 全部用真实临时目录（前缀 `attestkern-cov-q-`）造仓库特征：不 mock fs、不执行任何测试命令。
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { selfVerifyCommandDetector } from '../../../../src/kernel/adapters/tool/verify/selfVerifyCommandDetector.ts';

const roots: string[] = [];
const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cov-q-detect-'));
  roots.push(root);
  return root;
};
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

const writeAt = async (root: string, rel: string, content = ''): Promise<void> => {
  const target = join(root, rel);
  await mkdir(join(target, '..'), { recursive: true });
  await writeFile(target, content, 'utf8');
};

test('空串 / 不存在的工作区根 ⇒ 不启用（undefined）', async () => {
  assert.equal(selfVerifyCommandDetector.detect(''), undefined);
  assert.equal(selfVerifyCommandDetector.detect('   '), undefined);
  assert.equal(selfVerifyCommandDetector.detect(join(tmpdir(), 'attestkern-cov-q-never-exists')), undefined);
  // 根是普通文件：existsSync 为 true，但所有读取/列目录失败都被吞掉。
  const root = await tempRoot();
  const file = join(root, 'plain.txt');
  await writeFile(file, 'x', 'utf8');
  assert.equal(selfVerifyCommandDetector.detect(file), undefined);
});

test('包管理：package.json 声明非空 scripts.test ⇒ npm test', async () => {
  const root = await tempRoot();
  await writeAt(root, 'package.json', JSON.stringify({ scripts: { test: 'vitest run' } }));
  assert.equal(selfVerifyCommandDetector.detect(root), 'npm test');
});

test('package.json 各类非法形状 ⇒ 规则不命中并继续下探', async () => {
  const shapes = [
    '{ not json',
    'null',
    '[]',
    '42',
    '"text"',
    JSON.stringify({}),
    JSON.stringify({ scripts: null }),
    JSON.stringify({ scripts: [] }),
    JSON.stringify({ scripts: { test: 42 } }),
    JSON.stringify({ scripts: { test: '' } }),
    JSON.stringify({ scripts: { test: '   ' } }),
  ];
  for (const content of shapes) {
    const root = await tempRoot();
    await writeAt(root, 'package.json', content);
    await writeAt(root, 'Cargo.toml', '');
    assert.equal(selfVerifyCommandDetector.detect(root), 'cargo test', content);
  }
});

test('Python：pytest.ini / conftest.py / tox.ini / setup.cfg / pyproject.toml 各自命中', async () => {
  const cases: readonly (readonly [string, string])[] = [
    ['pytest.ini', ''],
    ['conftest.py', ''],
    ['tox.ini', '[pytest]\naddopts = -q\n'],
    ['setup.cfg', '[tool:pytest]\n'],
    ['pyproject.toml', '[tool.pytest.ini_options]\n'],
  ];
  for (const [rel, content] of cases) {
    const root = await tempRoot();
    await writeAt(root, rel, content);
    assert.equal(selfVerifyCommandDetector.detect(root), 'pytest -q', rel);
  }
});

test('Python：无 pytest 段 / pytest 字样但非配置 ⇒ 不命中', async () => {
  const cases: readonly (readonly [string, string])[] = [
    ['tox.ini', '[metadata]\nname = demo\n'],
    ['setup.cfg', '[metadata]\nname = demo\n'],
    ['pyproject.toml', '[build-system]\n'],
  ];
  for (const [rel, content] of cases) {
    const root = await tempRoot();
    await writeAt(root, rel, content);
    assert.equal(selfVerifyCommandDetector.detect(root), undefined, rel);
  }
});

test('Python：tests / test 目录下的 test_*.py 与 *_test.py 命中；无关文件不命中', async () => {
  for (const [dir, name] of [
    ['tests', 'test_api.py'],
    ['test', 'api_test.py'],
    ['tests', 'helper.py'],
  ] as const) {
    const root = await tempRoot();
    await writeAt(root, join(dir, name), '');
    const expected = name === 'helper.py' ? undefined : 'pytest -q';
    assert.equal(selfVerifyCommandDetector.detect(root), expected, `${dir}/${name}`);
  }
});

test('Python：tests 是文件而非目录 ⇒ 列目录失败被吞掉', async () => {
  const root = await tempRoot();
  await writeAt(root, 'tests', 'not a dir');
  assert.equal(selfVerifyCommandDetector.detect(root), undefined);
});

test('自动入口遇到根目录 Maven 与 Gradle 冲突时停止，不选其中之一也不改跑其他工具', async () => {
  for (const file of ['build.gradle', 'build.gradle.kts']) {
    const root = await tempRoot();
    await writeAt(root, 'pom.xml');
    await writeAt(root, file);
    await writeAt(root, 'Makefile', 'test:\n');
    assert.equal(selfVerifyCommandDetector.detect(root), undefined);
  }
});

test('Cargo / Go / Maven / Gradle（含 kts）各命中', async () => {
  const cases: readonly (readonly [string, string])[] = [
    ['Cargo.toml', 'cargo test'],
    ['go.mod', 'go test ./...'],
    ['pom.xml', 'mvn -q test'],
    ['build.gradle', 'gradle test'],
    ['build.gradle.kts', 'gradle test'],
  ];
  for (const [rel, command] of cases) {
    const root = await tempRoot();
    await writeAt(root, rel, '');
    assert.equal(selfVerifyCommandDetector.detect(root), command, rel);
  }
});

test('Ruby：Gemfile + .rspec 或 spec 目录 ⇒ rspec；只有 Gemfile 不命中', async () => {
  const withRspec = await tempRoot();
  await writeAt(withRspec, 'Gemfile', '');
  await writeAt(withRspec, '.rspec', '');
  assert.equal(selfVerifyCommandDetector.detect(withRspec), 'bundle exec rspec');

  const withSpec = await tempRoot();
  await writeAt(withSpec, 'Gemfile', '');
  await mkdir(join(withSpec, 'spec'), { recursive: true });
  assert.equal(selfVerifyCommandDetector.detect(withSpec), 'bundle exec rspec');

  const withGemfileOnly = await tempRoot();
  await writeAt(withGemfileOnly, 'Gemfile', '');
  assert.equal(selfVerifyCommandDetector.detect(withGemfileOnly), undefined);
});

test('.NET：根目录 .sln / .csproj（大小写不敏感）⇒ dotnet test', async () => {
  for (const name of ['demo.sln', 'demo.csproj', 'DEMO.SLN']) {
    const root = await tempRoot();
    await writeAt(root, name, '');
    assert.equal(selfVerifyCommandDetector.detect(root), 'dotnet test', name);
  }
  const none = await tempRoot();
  await writeAt(none, 'readme.md', '');
  assert.equal(selfVerifyCommandDetector.detect(none), undefined);
});

test('Makefile：真实 test 目标命中；变量赋值 / 前缀目标 / 缺失均不命中', async () => {
  const cases: readonly (readonly [string | undefined, string | undefined])[] = [
    ['test:\n\tnpm test\n', 'make test'],
    ['all:\n\t@echo hi\ntest :\n\t@echo test\n', 'make test'],
    ['test := 1\n', undefined],
    ['test-all:\n\t@echo hi\n', undefined],
    ['all:\n\t@echo hi\n', undefined],
    [undefined, undefined],
  ];
  for (const [content, command] of cases) {
    const root = await tempRoot();
    if (content !== undefined) await writeAt(root, 'Makefile', content);
    assert.equal(selfVerifyCommandDetector.detect(root), command, String(content));
  }
});

test('优先级：npm > python > cargo > go > mvn > gradle > rspec > dotnet > make', async () => {
  const root = await tempRoot();
  for (const rel of [
    'package.json',
    'pytest.ini',
    'Cargo.toml',
    'go.mod',
    'pom.xml',
    'build.gradle',
    'Gemfile',
    '.rspec',
    'demo.sln',
    'Makefile',
  ]) {
    await writeAt(root, rel, rel === 'package.json' ? JSON.stringify({ scripts: { test: 'x' } }) : '');
  }
  await writeAt(root, 'Makefile', 'test:\n');
  assert.equal(selfVerifyCommandDetector.detect(root), 'npm test');
});
