/**
 * 覆盖补测：`verify/testCommandNarrower.ts`（测试命令定向收窄）与
 * `verify/mutationTargets.ts`（变更目标解析）。
 *
 * 纯逻辑 + 真实 `PatchApplier` 解析：不执行任何命令、不落盘。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TestCommandNarrower } from '../../../../src/kernel/adapters/tool/verify/testCommandNarrower.ts';
import { MutationTargets } from '../../../../src/kernel/adapters/tool/verify/mutationTargets.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';

test('isTestPath：各生态命名约定命中；源码/助手文件不命中', () => {
  const hits = [
    'src/a.test.ts',
    'src/a.spec.tsx',
    'test_api.py',
    'api_test.rb',
    'api_spec.rb',
    'pkg/a_test.go',
    'FooTest.java',
    'FooTests.cs',
    'FooIT.kt',
    'tests/integration.rs',
    'crate/tests/integration.rs',
    'C:\\work\\src\\a.test.ts',
  ];
  for (const file of hits) assert.equal(TestCommandNarrower.isTestPath(file), true, file);

  const misses = [
    'src/a.ts',
    'src/atest.ts',
    'tests/fixtures.ts',
    'README.md',
    'pkg/a.go',
    'Foo.java',
    'crate/src/foo.rs',
    'crate/tests/nested/a.rs',
    '',
  ];
  for (const file of misses) assert.equal(TestCommandNarrower.isTestPath(file), false, file);
});

test('narrow：识别不了的命令原样返回', () => {
  for (const command of ['make test', 'npm run build', 'go build ./...', 'echo test', 'cargo build']) {
    assert.equal(TestCommandNarrower.narrow(command, ['a.test.ts']), command);
  }
});

test('narrow（npm/pnpm/yarn）：-- 透传 + 去重 + 忽略非测试文件；无目标原样返回', () => {
  assert.equal(
    TestCommandNarrower.narrow('npm test', ['src/a.test.ts', 'src/a.test.ts', 'src/helper.ts']),
    'npm test -- src/a.test.ts',
  );
  assert.equal(
    TestCommandNarrower.narrow('pnpm test', ['src/a.spec.ts']),
    'pnpm test -- src/a.spec.ts',
  );
  assert.equal(
    TestCommandNarrower.narrow('yarn run test', ['src/a.test.ts', 'src/b.test.ts']),
    'yarn run test -- src/a.test.ts src/b.test.ts',
  );
  assert.equal(TestCommandNarrower.narrow('npm test', []), 'npm test');
  assert.equal(TestCommandNarrower.narrow('npm test', ['src/a.ts', '  ']), 'npm test');
});

test('narrow（pytest / jest / vitest / mocha / rspec）：位置参数形态', () => {
  assert.equal(
    TestCommandNarrower.narrow('pytest -q', ['tests/test_a.py']),
    'pytest -q tests/test_a.py',
  );
  assert.equal(
    TestCommandNarrower.narrow('python3 -m pytest', ['tests/test_a.py']),
    'python3 -m pytest tests/test_a.py',
  );
  assert.equal(TestCommandNarrower.narrow('npx jest', ['a.test.ts']), 'npx jest a.test.ts');
  assert.equal(TestCommandNarrower.narrow('vitest run', ['a.test.ts']), 'vitest run a.test.ts');
  assert.equal(TestCommandNarrower.narrow('mocha', ['a.spec.ts']), 'mocha a.spec.ts');
  assert.equal(TestCommandNarrower.narrow('rspec', ['spec/a_spec.rb']), 'rspec spec/a_spec.rb');
  assert.equal(
    TestCommandNarrower.narrow('bundle exec rspec', ['spec/a_spec.rb']),
    'bundle exec rspec spec/a_spec.rb',
  );
});

test('narrow（go）：按包目录收窄，先剥掉 ./... 范围参数；绝对路径/根目录文件拒绝', () => {
  assert.equal(
    TestCommandNarrower.narrow('go test ./...', ['pkg/a_test.go', 'pkg/sub/b_test.go']),
    'go test ./pkg ./pkg/sub',
  );
  assert.equal(TestCommandNarrower.narrow('go test', ['a_test.go']), 'go test', '包根目录无法表达');
  assert.equal(
    TestCommandNarrower.narrow('go test ./...', ['/abs/pkg/a_test.go', 'C:/pkg/a_test.go']),
    'go test ./...',
    '无可用目标时原样返回（范围参数保持）',
  );
  assert.equal(
    TestCommandNarrower.narrow('go test ./...', ['pkg/a_test.go', 'pkg/a_test.go']),
    'go test ./pkg',
  );
});

test('narrow（cargo）：只认 tests/<name>.rs，按 --test 逐目标', () => {
  assert.equal(
    TestCommandNarrower.narrow('cargo test', ['tests/a.rs', 'tests/b.rs', 'src/lib.rs']),
    'cargo test --test a --test b',
  );
  assert.equal(TestCommandNarrower.narrow('cargo test --all', ['tests/a.rs', 'tests/nested/b.rs']), 'cargo test --all --test a');
  assert.equal(TestCommandNarrower.narrow('cargo test', ['src/lib.rs']), 'cargo test');
});

test('narrow（Maven）：从 src/test/java 抽类名，按 -Dtest= 逗号连接', () => {
  assert.equal(
    TestCommandNarrower.narrow('mvn test', ['src/test/java/com/x/FooTest.java', 'src/test/java/com/x/BarTest.java']),
    'mvn test -Dtest=FooTest,BarTest',
  );
  assert.equal(
    TestCommandNarrower.narrow('mvn.cmd test', ['src/test/java/com/x/FooTest.java']),
    'mvn.cmd test -Dtest=FooTest',
  );
  assert.equal(TestCommandNarrower.narrow('mvn test', ['src/main/java/FooTest.java']), 'mvn test');
});

test('narrow（Gradle）：全限定名 --tests；.kt 同样去扩展名', () => {
  assert.equal(TestCommandNarrower.narrow('gradle test', ['src/test/java/com/x/FooTest.java']),
    'gradle test --tests com.x.FooTest',
  );
  // 绝对路径也能抽全限定名（fqcnAfter 的前导 `/` 分支）。
  assert.equal(
    TestCommandNarrower.narrow('gradle test', ['/repo/src/test/java/com/x/FooTest.java']),
    'gradle test --tests com.x.FooTest',
  );
  assert.equal(
    TestCommandNarrower.narrow('gradlew test', ['src/test/java/com/x/FooTest.kt']),
    'gradlew test --tests com.x.FooTest',
  );
  assert.equal(TestCommandNarrower.narrow('gradle test', ['foo/Bar.java']), 'gradle test');
});

test('narrow（dotnet）：只取首个目标并加引号（避免 | 撞 shell 管道）', () => {
  assert.equal(
    TestCommandNarrower.narrow('dotnet test', ['tests/FooTests.cs', 'tests/BarTests.cs']),
    'dotnet test --filter "FullyQualifiedName~FooTests"',
  );
  assert.equal(TestCommandNarrower.narrow('dotnet test', ['FooTest.vb']), 'dotnet test');
});

test('narrow：单次最多 8 个目标（超出的丢弃）', () => {
  const files = Array.from({ length: 12 }, (_, index) => `src/t${String(index)}.test.ts`);
  const command = TestCommandNarrower.narrow('npm test', files);
  assert.equal(command.split(' ').length, 3 + TestCommandNarrower.MAX_TARGETS);
  assert.equal(command.endsWith('t7.test.ts'), true);
});

test('MutationTargets.of：非落盘工具/缺 path ⇒ 空；显式 path 保留', () => {
  assert.deepEqual(MutationTargets.of('read_file', { path: 'a.ts' }), []);
  assert.deepEqual(MutationTargets.of(TOOL_NAMES.writeFile, {}), []);
  assert.deepEqual(MutationTargets.of(TOOL_NAMES.writeFile, { path: '' }), []);
  assert.deepEqual(MutationTargets.of(TOOL_NAMES.writeFile, { path: 42 }), []);
  assert.deepEqual(MutationTargets.of(TOOL_NAMES.writeFile, { path: 'a.ts' }), ['a.ts']);
  assert.deepEqual(MutationTargets.of(TOOL_NAMES.edit, { path: 'a.ts' }), ['a.ts']);
});

test('MutationTargets.of（apply_patch）：显式 path 与补丁目标合并去重、保持顺序', () => {
  const patch = [
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,1 +1,2 @@',
    ' line',
    '+added',
    '--- a/src/b.ts',
    '+++ b/src/b.ts',
    '@@ -1,1 +1,1 @@',
    '-old',
    '+new',
  ].join('\n');
  assert.deepEqual(MutationTargets.of(TOOL_NAMES.applyPatch, { patch }), ['src/a.ts', 'src/b.ts']);
  assert.deepEqual(MutationTargets.of(TOOL_NAMES.applyPatch, { path: 'src/a.ts', patch }), [
    'src/a.ts',
    'src/b.ts',
  ]);
  assert.deepEqual(MutationTargets.of(TOOL_NAMES.applyPatch, { patch: 'not a patch' }), []);
  assert.deepEqual(MutationTargets.of(TOOL_NAMES.applyPatch, { patch: 42 }), []);
  // 删除文件（目标为 /dev/null）解析失败 ⇒ 不猜路径。
  assert.deepEqual(
    MutationTargets.of(TOOL_NAMES.applyPatch, {
      patch: ['--- a/x.ts', '+++ /dev/null', '@@ -1,1 +0,0 @@', '-x'].join('\n'),
    }),
    [],
  );
});

test('MutationTargets.addedText：write_file / edit / apply_patch 的新增文本；其余工具 undefined', () => {
  assert.equal(MutationTargets.addedText(TOOL_NAMES.writeFile, { content: 'hello' }), 'hello');
  assert.equal(MutationTargets.addedText(TOOL_NAMES.writeFile, { content: 42 }), undefined);
  assert.equal(MutationTargets.addedText(TOOL_NAMES.edit, { new_string: 'new' }), 'new');
  assert.equal(MutationTargets.addedText(TOOL_NAMES.shell, { command: 'x' }), undefined);

  const patch = ['--- a/a.ts', '+++ b/a.ts', '@@ -1,1 +1,3 @@', ' line', '+one', '+two'].join('\n');
  assert.equal(MutationTargets.addedText(TOOL_NAMES.applyPatch, { patch }), 'one\ntwo');
  assert.equal(MutationTargets.addedText(TOOL_NAMES.applyPatch, { patch: 'no additions' }), undefined);
  assert.equal(MutationTargets.addedText(TOOL_NAMES.applyPatch, { patch: 42 }), undefined);
});
