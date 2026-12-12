/**
 * cov-200b / memory 残余缺口：值槽冲突、间隔效应边界、失败反思坏行、AES 密钥来源与治理拒绝消息。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';

import type { MemoryFact } from '../../../../src/contracts/ports/memory/longTermMemory/memoryFact.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import { AesGcmTextCodec } from '../../../../src/kernel/adapters/memory/aesGcmTextCodec.ts';
import { FailureReflectionStore } from '../../../../src/kernel/adapters/memory/failureReflectionStore.ts';
import { FileLongTermMemory } from '../../../../src/kernel/adapters/memory/fileLongTermMemory.ts';
import { MemoryGovernance } from '../../../../src/kernel/adapters/memory/memoryGovernance.ts';
import { MemoryValueSlot } from '../../../../src/kernel/adapters/memory/memoryValueSlot.ts';
import { SpacingEffect } from '../../../../src/kernel/adapters/memory/spacingEffect.ts';

const factOf = (overrides: Partial<MemoryFact> = {}): MemoryFact => ({
  id: 'f1',
  text: '生产端口是 58217',
  importance: 3,
  createdAt: '2026-01-01T00:00:00.000Z',
  sessionId: 's',
  source: 'tool',
  ...overrides,
});

test('MemoryValueSlot：同槽位不同取值判冲突，同文/异槽不判', () => {
  assert.equal(MemoryValueSlot.normalize('  Production  Port: 58217 '), 'production port 58217');
  assert.equal(MemoryValueSlot.slotOf('version 1.2.3 released'), 'version # # # released');
  assert.equal(MemoryValueSlot.conflicts('生产端口是 58217', '生产端口是 58218'), true);
  assert.equal(MemoryValueSlot.conflicts('生产端口是 58217', '生产端口是 58217'), false);
  assert.equal(MemoryValueSlot.conflicts('生产端口是 58217', '测试端口是 58217'), false);
});

test('SpacingEffect：锚点非法 / 时间倒流 / 保留率非有限值都按不衰减处理', () => {
  assert.equal(SpacingEffect.anchorMsOf(factOf({ lastRecallAt: 'not-a-date' })), 0);
  assert.equal(
    SpacingEffect.anchorMsOf(factOf({ lastRecallAt: '2026-01-02T00:00:00.000Z' })),
    Date.parse('2026-01-02T00:00:00.000Z'),
  );
  assert.equal(SpacingEffect.retention(1_000, 0, 30), 1);
  assert.equal(SpacingEffect.retention(1_000, 2_000, 30), 1);
  assert.ok(SpacingEffect.retention(2_000, 1_000, 30) < 1);
  assert.equal(SpacingEffect.reinforcedStability(10, Number.NaN), 10);
  assert.ok(SpacingEffect.reinforcedStability(10, 0) > 10);
  assert.equal(SpacingEffect.reinforcedStability(3_600, 0.5), 3_650);
});

test('FailureReflectionStore：空 targets 直接空；坏行（非对象/缺字段）被过滤', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-200b-memory-'));
  try {
    const path = join(directory, 'reflections.jsonl');
    writeFileSync(
      path,
      [
        'null',
        '42',
        '{"id":"x"}',
        JSON.stringify({
          id: 'ok',
          toolName: 'shell',
          targets: ['a.ts'],
          command: 'npm test',
          exitCode: 1,
          digest: 'boom',
          at: '2026-01-01T00:00:00.000Z',
        }),
      ].join('\n'),
    );

    const store = new FailureReflectionStore(directory, { path });
    assert.deepEqual(await store.recall({ targets: [] }), []);
    const hits = await store.recall({ targets: ['a.ts'] });
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.toolName, 'shell');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('AesGcmTextCodec：密钥文件已存在则复用；密钥文件为空且无环境变量时 fail-closed', () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-200b-aes-'));
  try {
    const keyFile = join(directory, 'memory.key');
    writeFileSync(keyFile, 'secret-key');
    const withFile = new AesGcmTextCodec({ keyFile });
    const payload = withFile.encode('hello');
    assert.equal(withFile.decode(payload), 'hello');

    const emptyKeyFile = join(directory, 'empty.key');
    writeFileSync(emptyKeyFile, '');
    assert.throws(
      () => new AesGcmTextCodec({ keyFile: emptyKeyFile }).encode('hello'),
      /已存在但读不出内容/u,
    );

    KernelEnv.withSnapshot({ ...process.env, ATTESTKERN_MEMORY_KEY: 'env-secret' }, () => {
      const fromEnv = new AesGcmTextCodec({ keyFile: join(directory, 'unused.key') });
      assert.equal(fromEnv.decode(fromEnv.encode('env')), 'env');
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('FileLongTermMemory：治理拒绝且无 reason 时消息回落 unknown', () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-200b-governance-'));
  const admitSpy = vi
    .spyOn(MemoryGovernance, 'admit')
    .mockReturnValueOnce({ ok: false } as never);
  try {
    const memory = new FileLongTermMemory(join(directory, 'mem.jsonl'));
    assert.throws(() => memory.remember(factOf()), /MEMORY_REJECTED: unknown/u);
  } finally {
    admitSpy.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});
