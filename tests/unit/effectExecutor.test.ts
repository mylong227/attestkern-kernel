/**
 * `EffectExecutor` 判据：裁决 / 审计 / 拒绝 fail-closed / writeFiles 逐路径。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { SandboxDecision } from '../../src/contracts/ports/runtime/sandbox/sandboxDecision.ts';
import type { SandboxPort } from '../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';
import {
  EffectDeniedError,
  EffectExecutor,
  type EffectDecisionRecord,
} from '../../src/kernel/core/effects/effectExecutor.ts';

/** 固定裁决的沙箱替身。 */
class StubSandbox implements SandboxPort {
  public readonly name = 'stub';
  private readonly decisions: SandboxDecision[];

  public constructor(decisions: readonly SandboxDecision[]) {
    this.decisions = [...decisions];
  }

  public async check(): Promise<SandboxDecision> {
    const next = this.decisions.shift();
    return next ?? { allowed: true };
  }
}

test('EffectExecutor：无沙箱时拒绝且不执行命令', async () => {
  const records: EffectDecisionRecord[] = [];
  const executor = new EffectExecutor({ onDecision: (record) => records.push(record) });
  let ran = false;
  await assert.rejects(executor.runCommand(
    { kind: 'command', target: 'npm test', purpose: '验证' },
    async () => {
      ran = true;
      return 42;
    },
  ), EffectDeniedError);
  assert.equal(ran, false);
  assert.equal(records.length, 1);
  assert.equal(records[0]?.allowed, false);
});

test('EffectExecutor：拒绝即抛 EffectDeniedError，执行体不运行', async () => {
  const records: EffectDecisionRecord[] = [];
  const sandbox = new StubSandbox([
    { allowed: false, reason: '工作区外写入', category: 'path' },
  ]);
  const executor = new EffectExecutor({ sandbox, onDecision: (record) => records.push(record) });
  let ran = false;
  await assert.rejects(
    executor.runCommand({ kind: 'command', target: 'rm -rf /', purpose: '危险命令' }, async () => {
      ran = true;
      return 1;
    }),
    (error: unknown) => {
      assert.ok(error instanceof EffectDeniedError);
      assert.equal(error.code, 'EFFECT_DENIED');
      assert.equal(error.category, 'path');
      assert.match(error.message, /危险命令/);
      return true;
    },
  );
  assert.equal(ran, false);
  assert.equal(records[0]?.allowed, false);
  assert.equal(records[0]?.reason, '工作区外写入');
});

test('EffectExecutor.writeFiles：逐路径裁决，拒绝后不再执行写入体', async () => {
  const sandbox = new StubSandbox([
    { allowed: true },
    { allowed: false, reason: '越界', category: 'path' },
  ]);
  const executor = new EffectExecutor({ sandbox, onDecision: () => undefined });
  let ran = false;
  await assert.rejects(
    executor.writeFiles(['/a', '/b', '/c'], '提交', async () => {
      ran = true;
    }),
    EffectDeniedError,
  );
  assert.equal(ran, false);
});
