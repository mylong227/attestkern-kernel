/**
 * `GateMutationAudit` 的判据（2026-11-10 机检硬化）。
 *
 * 旧 `m4-gate-bypass` 只数 `test(`：五个空用例照样绿。本判据要求每个变异用例真的调用
 * 断言/门禁辅助；空体或只留注释必须红。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

interface GateMutationAuditLike {
  analyze(text: string): { ok: boolean; tests: number; wired: number };
}

const loadAudit = async (): Promise<GateMutationAuditLike> => {
  const module = await GateScriptLoader.load<{ GateMutationAudit: GateMutationAuditLike }>(
    REPO,
    'scripts/lib/gateMutationAudit.mjs',
  );
  return module.GateMutationAudit;
};

test('真实 gateMutation.test.ts：5 个变异且每个都有断言/辅助调用', async () => {
  const audit = await loadAudit();
  const text = readFileSync(join(REPO, 'tests/unit/gateMutation.test.ts'), 'utf8');
  const result = audit.analyze(text);
  assert.equal(result.ok, true, `真实判据应通过（tests=${String(result.tests)}, wired=${String(result.wired)}）`);
  assert.ok(result.tests >= 5);
  assert.equal(result.wired, result.tests);
});

test('变异用例被改成空体 ⇒ 红灯（不得只数 test( 文本）', async () => {
  const audit = await loadAudit();
  const empty = [
    "test('a', () => {});",
    "test('b', () => {});",
    "test('c', () => {});",
    "test('d', () => {});",
    "test('e', () => {});",
  ].join('\n');
  const result = audit.analyze(empty);
  assert.equal(result.tests, 5);
  assert.equal(result.wired, 0);
  assert.equal(result.ok, false);

  const oneEmpty = [
    "test('a', () => { assert.equal(1, 1); });",
    "test('b', () => { assert.equal(1, 1); });",
    "test('c', () => { assert.equal(1, 1); });",
    "test('d', () => { assert.equal(1, 1); });",
    "test('e', () => {});",
  ].join('\n');
  assert.equal(audit.analyze(oneEmpty).ok, false, '少一条断言也必须红');
});

test('少于 5 个变异 ⇒ 红灯', async () => {
  const audit = await loadAudit();
  const text = [
    "test('a', () => { assert.equal(1, 1); });",
    "test('b', () => { assert.equal(1, 1); });",
    "test('c', () => { assert.equal(1, 1); });",
    "test('d', () => { assert.equal(1, 1); });",
  ].join('\n');
  assert.equal(audit.analyze(text).ok, false);
});
