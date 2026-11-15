/**
 * `WorkerRegistry` 判据（2026-11-15）：worker 注册/选择的 fail-closed 语义。
 *
 * 为什么单列：`delegate` 的 worker 选择走注册表，重名静默覆盖或未注册回退默认 worker
 * 都会让「谁在执行」不可审计。此前该域只有组合根间接覆盖（ARCHITECTURE §7.2 薄区披露），
 * 本判据钉住：注册顺序、按名取同实例、重名抛错、未注册抛错（不回退）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { WorkerRegistry } from '../../src/kernel/worker/workerRegistry.ts';
import type {
  Worker,
  WorkerRequest,
  WorkerResult,
} from '../../src/contracts/ports/worker/worker.ts';

/** 最小 worker 桩：只暴露注册表需要的 name 与 run。 */
const workerOf = (name: string, output: string): Worker => ({
  name,
  run: async (_request: WorkerRequest): Promise<WorkerResult> => ({
    ok: true,
    output,
    durationMs: 1,
  }),
});

test('WorkerRegistry：注册顺序与按名选择返回同一实例', () => {
  const registry = new WorkerRegistry();
  const alpha = workerOf('alpha', 'a');
  const beta = workerOf('beta', 'b');
  registry.register(alpha);
  registry.register(beta);
  assert.deepEqual(registry.names(), ['alpha', 'beta']);
  assert.equal(registry.get('alpha'), alpha);
  assert.equal(registry.get('beta'), beta);
});

test('WorkerRegistry：重名与未注册一律 fail-closed（不静默覆盖/不回退）', () => {
  const registry = new WorkerRegistry();
  registry.register(workerOf('alpha', 'a'));
  assert.throws(() => registry.register(workerOf('alpha', 'b')), /alpha/u);
  assert.throws(() => registry.get('missing'), /missing/u);
});
