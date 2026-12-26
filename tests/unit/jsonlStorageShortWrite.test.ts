/**
 * `JsonlStorage.append` 短写兜底（2026-12-12 CR5）：写未写满时必须**先回滚到写前长度**再抛，
 * 否则半截行留在盘上会让下一次追加粘行（比少写更糟）。该分支在真实磁盘上不可稳定构造，
 * 故只包一层 `open()`：让目标文件的 `write` 返回短计数，其余 fd 操作走真实实现。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, vi } from 'vitest';

const state = vi.hoisted(() => ({ shortWritePath: '' }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const open = (async (path: string, flags: string, mode?: number) => {
    const handle = await actual.open(path, flags, mode);
    if (String(path) !== state.shortWritePath) {
      return handle;
    }
    return {
      stat: () => handle.stat(),
      readFile: (encoding: BufferEncoding) => handle.readFile(encoding),
      write: async () => ({ bytesWritten: 0, buffer: Buffer.alloc(0) }),
      truncate: (size: number) => handle.truncate(size),
      datasync: () => handle.datasync(),
      close: () => handle.close(),
    };
  }) as typeof actual.open;
  return { ...actual, open };
});

import { JsonlStorage } from '../../src/kernel/adapters/storage/jsonlStorage.ts';
import { SessionFileCodec } from '../../src/kernel/adapters/storage/sessionFileCodec.ts';

const roots: string[] = [];

const tempRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-jsonl-short-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const eventOf = (seq: number): {
  readonly id: string;
  readonly type: 'system';
  readonly sessionId: string;
  readonly timestamp: string;
  readonly seq: number;
  readonly payload: { readonly content: string };
} => ({
  id: `e${String(seq)}`,
  type: 'system',
  sessionId: 'short-write',
  timestamp: '2026-12-12T00:00:00.000Z',
  seq,
  payload: { content: `c${String(seq)}` },
});

test('CR5：短写 ⇒ STORAGE_CORRUPT 且文件回滚到写前长度（不留半截行）', async () => {
  const root = tempRoot();
  const storage = new JsonlStorage(root);
  const first = eventOf(1);
  const second = eventOf(2);
  await storage.append('short-write', [first], 0);
  const file = join(root, `${SessionFileCodec.encode('short-write')}.jsonl`);
  const before = readFileSync(file, 'utf8');
  state.shortWritePath = file;
  try {
    await assert.rejects(
      () => storage.append('short-write', [first, second], 1),
      (error: unknown) => {
        assert.equal((error as { readonly code?: unknown }).code, 'STORAGE_CORRUPT');
        return true;
      },
    );
  } finally {
    state.shortWritePath = '';
  }
  assert.equal(readFileSync(file, 'utf8'), before, '短写后必须 truncate 回写前长度');
  await storage.append('short-write', [first, second], 1);
  assert.equal(readFileSync(file, 'utf8').split('\n').filter((line) => line !== '').length, 2);
});
