/**
 * cov-200b / storage 残余缺口：MemoryStorage 追加/列举、EncryptedStorage 可选列举、
 * JSONL 坏事件与摘要旁路、附件外置的混合大小与扩展名回落。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';

import type { StoragePort } from '../../../../src/contracts/ports/memory/storage/storagePort.ts';
import type { FileAttachment } from '../../../../src/contracts/ports/model/fileAttachment.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { EncryptedStorage } from '../../../../src/kernel/adapters/storage/encryptedStorage.ts';
import { JsonlStorage } from '../../../../src/kernel/adapters/storage/jsonlStorage.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { SqliteStorage } from '../../../../src/kernel/adapters/storage/sqliteStorage.ts';
import {
  SessionAttachmentSpiller,
  SPILL_THRESHOLD_CHARS,
} from '../../../../src/kernel/adapters/storage/sessionAttachmentSpiller.ts';
import { SessionSummarySidecar } from '../../../../src/kernel/util/sessionSummarySidecar.ts';

const eventOf = (id: string): SessionEvent => ({
  id,
  type: 'user',
  sessionId: 's1',
  timestamp: '2026-01-01T00:00:00.000Z',
  seq: Number(id.replace(/\D/gu, '')),
  payload: 'text',
});

test('MemoryStorage：save/load/列举过滤合成键与空键、append 含前缀校验', async () => {
  const storage = new MemoryStorage();
  await storage.save('s1', [eventOf('1')]);
  await storage.save('', [eventOf('2')]);
  await storage.save('checkpoint:x', [eventOf('3')]);
  await storage.save('checkpoint_index:y', [eventOf('4')]);

  assert.deepEqual(await storage.listSessions(), ['s1']);
  assert.deepEqual(await storage.load('missing'), []);
  assert.equal((await storage.load('s1')).length, 1);

  await storage.append('s2', [eventOf('1'), eventOf('2')], 0);
  assert.equal((await storage.load('s2')).length, 2);
  await storage.append('s2', [eventOf('1'), eventOf('2'), eventOf('3')], 2);
  assert.equal((await storage.load('s2')).length, 3);
  await assert.rejects(storage.append('s2', [eventOf('1')], 9), /前置校验失败/u);
});

test('EncryptedStorage：内层未实现 listSessions 时回落空列表', async () => {
  const inner: StoragePort = {
    name: 'inner',
    atomicAppend: false,
    save: async () => undefined,
    load: async () => [],
    append: async () => undefined,
  };
  const codec = {
    encode: (plain: string) => plain,
    decode: (encoded: string) => encoded,
  };
  const storage = new EncryptedStorage(inner, codec);
  assert.deepEqual(await storage.listSessions(), []);
});

test('JsonlStorage：合法 JSON 但非会话事件的行按损坏事件拒绝', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-200b-jsonl-'));
  try {
    writeFileSync(join(directory, 's1.jsonl'), '{"type":"user"}\n');
    const storage = new JsonlStorage(directory);
    await assert.rejects(storage.load('s1'), /损坏事件/u);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('JsonlStorage：摘要旁路写入失败只告警（不影响主流程）', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-200b-jsonl-warn-'));
  const writeSpy = vi
    .spyOn(SessionSummarySidecar, 'writeSessionSummary')
    .mockResolvedValueOnce(false);
  try {
    const storage = new JsonlStorage(directory);
    await storage.save('s1', [eventOf('1')]);
    await storage.writeSummary('s1', [eventOf('1')]);
    // save() 自身会写一次旁路摘要，writeSummary() 再写一次 ⇒ 共 2 次；失败只告警。
    assert.equal(writeSpy.mock.calls.length, 2);
  } finally {
    writeSpy.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('SessionAttachmentSpiller：混合大小附件只外置超阈值者，未知类型回落文件名/`.bin`', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-200b-spill-'));
  try {
    const spiller = new SessionAttachmentSpiller(directory);
    const big = 'A'.repeat(SPILL_THRESHOLD_CHARS + 8);
    const files: readonly FileAttachment[] = [
      { name: 'shot', mediaType: 'image/png', data: big },
      { name: 'note.txt', mediaType: 'application/octet-stream', data: 'small' },
      { name: 'noext', mediaType: 'application/octet-stream', data: big },
    ];

    const spilled = await spiller.spillFiles('s1', files);
    assert.equal(spilled[0]?.path?.startsWith('attachments/'), true);
    assert.equal(spilled[0]?.path?.endsWith('.png'), true);
    assert.equal(spilled[1]?.data, 'small');
    assert.equal(spilled[2]?.path?.endsWith('.bin'), true);

    const smallOnly = await spiller.spillFiles('s1', [files[1] as FileAttachment]);
    assert.equal(smallOnly[0]?.data, 'small');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('EncryptedStorage：内层实现 listSessions 时原样透传', async () => {
  const inner: StoragePort = {
    name: 'inner',
    atomicAppend: false,
    save: async () => undefined,
    load: async () => [],
    append: async () => undefined,
    listSessions: async () => ['s1'],
  };
  const codec = {
    encode: (plain: string) => plain,
    decode: (encoded: string) => encoded,
  };
  const storage = new EncryptedStorage(inner, codec);
  assert.deepEqual(await storage.listSessions(), ['s1']);
});

test('SqliteStorage：库内非事件行拒绝；追加前缀条数不符拒绝', async () => {
  const storage = new SqliteStorage(':memory:');
  try {
    await storage.save('s1', [{ bogus: true } as unknown as SessionEvent]);
    await assert.rejects(storage.load('s1'), /损坏事件/u);

    await storage.save('s2', [eventOf('1')]);
    await assert.rejects(storage.append('s2', [eventOf('1')], 5), /前缀不符/u);
    await assert.rejects(storage.append('s2', [eventOf('1'), eventOf('2')], 0), /前缀不符/u);
  } finally {
    storage.close();
  }
});