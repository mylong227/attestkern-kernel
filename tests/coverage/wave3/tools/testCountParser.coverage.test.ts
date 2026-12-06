/**
 * 覆盖补测：`adapters/tool/verify/testCountParser.ts`（纯文本计数解析）。
 *
 * 全覆盖口径：五种运行器的命令/输出识别、零测试证据、逐用例名回显剔除、计数提取边界。
 * 无 IO、无时钟，故不做任何 mock。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TestCountParser } from '../../../../src/kernel/adapters/tool/verify/testCountParser.ts';

test('runnerOf：五种运行器的命令特征（含 npx/python -m 前缀与路径形态）', () => {
  assert.equal(TestCountParser.runnerOf('node --test tests/a.test.mjs'), 'node-test');
  assert.equal(TestCountParser.runnerOf('npm exec node --test'), 'node-test');
  assert.equal(TestCountParser.runnerOf('npx vitest run'), 'vitest');
  assert.equal(TestCountParser.runnerOf('vitest run'), 'vitest');
  assert.equal(TestCountParser.runnerOf('npx jest'), 'jest');
  assert.equal(TestCountParser.runnerOf('jest --watchAll=false'), 'jest');
  assert.equal(TestCountParser.runnerOf('python3 -m pytest -q'), 'pytest');
  assert.equal(TestCountParser.runnerOf('pytest'), 'pytest');
  assert.equal(TestCountParser.runnerOf('go test ./...'), 'go-test');
  assert.equal(TestCountParser.runnerOf('npm test'), 'unknown');
  assert.equal(TestCountParser.runnerOf(''), 'unknown');
});

test('runnerOf：分隔符边界（& | ;）与词边界（不明前缀不误判）', () => {
  assert.equal(TestCountParser.runnerOf('cd x && vitest run'), 'vitest');
  assert.equal(TestCountParser.runnerOf('a; jest'), 'jest');
  assert.equal(TestCountParser.runnerOf('a | pytest'), 'pytest');
  assert.equal(TestCountParser.runnerOf('go test ./...'), 'go-test');
  assert.equal(TestCountParser.runnerOf('myvitest'), 'unknown');
  assert.equal(TestCountParser.runnerOf('node my-script.js'), 'unknown');
});

test('parse：vitest 输出（Test Files 兜底识别 + Tests 汇总行）', () => {
  const report = TestCountParser.parse(
    'npm test',
    [
      ' Test Files  1 passed (1)',
      '',
      '      Tests  2 failed | 3 passed (5)',
      '   Start at  10:00:00',
    ].join('\n'),
  );
  assert.deepEqual(report, {
    runner: 'vitest',
    total: 5,
    passed: 3,
    failed: 2,
    zeroEvidence: false,
  });
});

test('parse：node --test 输出（TAP 汇总行）', () => {
  const report = TestCountParser.parse(
    'node --test tests/x.test.mjs',
    ['# tests 7', '# pass 6', '# fail 1', '# duration_ms 12.5'].join('\n'),
  );
  assert.deepEqual(report, {
    runner: 'node-test',
    total: 7,
    passed: 6,
    failed: 1,
    zeroEvidence: false,
  });
});

test('parse：jest 输出（Tests: 汇总行）', () => {
  const report = TestCountParser.parse(
    'npx jest',
    ['PASS src/a.test.ts', 'Tests:       1 failed, 2 passed, 3 total', 'Snapshots:   0 total'].join(
      '\n',
    ),
  );
  assert.deepEqual(report, {
    runner: 'jest',
    total: 3,
    passed: 2,
    failed: 1,
    zeroEvidence: false,
  });
});

test('parse：pytest 输出（passed/failed/error 之和即总数）', () => {
  const report = TestCountParser.parse(
    'python -m pytest',
    ['=== 3 passed, 1 failed, 2 errors in 0.12s ===', 'collected 6 items'].join('\n'),
  );
  assert.deepEqual(report, {
    runner: 'pytest',
    total: 4,
    passed: 3,
    failed: 1,
    zeroEvidence: false,
  });
});

test('parse：go test / unknown 不臆造计数（只认包级 ok）', () => {
  const go = TestCountParser.parse('go test ./...', 'ok   example/pkg  0.12s');
  assert.deepEqual(go, { runner: 'go-test', total: 0, passed: 0, failed: 0, zeroEvidence: false });
  const unknown = TestCountParser.parse('npm test', 'everything fine');
  assert.deepEqual(unknown, {
    runner: 'unknown',
    total: 0,
    passed: 0,
    failed: 0,
    zeroEvidence: false,
  });
});

test('parse：零测试证据（各运行器形态都被识别）', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['node --test x', '# tests 0'],
    ['pytest', 'collected 0 items'],
    ['pytest', 'no tests ran in 0.01s'],
    ['go test ./...', 'no test files'],
    ['npx jest', 'No test files found'],
    ['npx jest', 'Tests:       0 total'],
  ];
  for (const [command, output] of cases) {
    assert.equal(TestCountParser.parse(command, output).zeroEvidence, true, `${command} / ${output}`);
  }
  assert.equal(TestCountParser.parse('npx vitest', 'Tests  2 passed (2)').zeroEvidence, false);
});

test('parse：逐用例名回显不参与读数（node TAP / jest-vitest / pytest 形态）', () => {
  const nodeTap = [
    '# Subtest: no tests ran here',
    'ok 1 - no test files case',
    'not ok 2 - collected 0 items case',
    '# tests 2',
    '# pass 1',
    '# fail 1',
  ].join('\n');
  const nodeReport = TestCountParser.parse('node --test', nodeTap);
  assert.equal(nodeReport.zeroEvidence, false, '用例名里的零测试字样不得被当读数');
  assert.deepEqual([nodeReport.total, nodeReport.passed, nodeReport.failed], [2, 1, 1]);

  const vitestEcho = [
    ' ✓ no test files found',
    ' ✕ No test files found',
    ' × collected 0 items',
    '      Tests  1 passed (1)',
  ].join('\n');
  const vitestReport = TestCountParser.parse('npx vitest', vitestEcho);
  assert.equal(vitestReport.zeroEvidence, false);
  assert.equal(vitestReport.total, 1);

  const pytestEcho = ['PASSED tests/test_a.py::test_no_tests_ran', 'FAILED tests/x.py::test_y', '=== 1 passed in 0.1s ==='].join(
    '\n',
  );
  const pytestReport = TestCountParser.parse('python -m pytest', pytestEcho);
  assert.equal(pytestReport.zeroEvidence, false);
  assert.deepEqual([pytestReport.total, pytestReport.passed], [1, 1]);
});

test('parse：计数缺失 / 0 值一律归零（不伪造正数）', () => {
  const vitestZero = TestCountParser.parse('vitest', '      Tests  0 passed (0)');
  assert.equal(vitestZero.total, 0);
  assert.equal(vitestZero.passed, 0);
  const jestNoCounts = TestCountParser.parse('jest', 'Tests: no totals here');
  assert.deepEqual([jestNoCounts.total, jestNoCounts.passed, jestNoCounts.failed], [0, 0, 0]);
});

test('parse：CRLF 与空输出不抛错', () => {
  assert.deepEqual(TestCountParser.parse('', ''), {
    runner: 'unknown',
    total: 0,
    passed: 0,
    failed: 0,
    zeroEvidence: false,
  });
  const crlf = TestCountParser.parse('npx vitest', 'Tests  1 passed (1)\r\n');
  assert.equal(crlf.total, 1);
});

test('parse：pytest 只有 error 时也计入失败（error 分支）', () => {
  const report = TestCountParser.parse('pytest', '=== 2 errors in 0.4s ===');
  assert.deepEqual([report.total, report.passed, report.failed], [2, 0, 2]);
});
