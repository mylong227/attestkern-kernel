/**
 * wave5 sweep：存储三件套——JSONL（原子写 / 追加前缀 / 归档回落 / 坏行严格性）、
 * 附件外置（内容寻址 + 阈值 + 缓存）、SQLite（事务 / 前缀 / 坏行）。
 *
 * 全部在 `attestkern-cov-t-` 临时目录或 `:memory:` 上跑；不触网、不起子进程。
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { JsonlStorage } from '../../../../src/kernel/adapters/storage/jsonlStorage.ts';
import {
  MEMORY_SPILL_THRESHOLD_CHARS,
  SPILL_THRESHOLD_CHARS,
  SessionAttachmentSpiller,
} from '../../../../src/kernel/adapters/storage/sessionAttachmentSpiller.ts';
import { SqliteStorage } from '../../../../src/kernel/adapters/storage/sqliteStorage.ts';
import { SessionArchiveLayout } from '../../../../src/kernel/adapters/storage/sessionArchiveLayout.ts';

const sessionArchives = new SessionArchiveLayout();
import type { FileAttachment } from '../../../../src/contracts/ports/model/fileAttachment.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';

/** 临时目录夹具（前缀 `attestkern-cov-t-`）。 */
class TempDir {
  public readonly path: string;

  private constructor(path: string) {
    this.path = path;
  }

  public static create(): TempDir {
    return new TempDir(mkdtempSync(join(tmpdir(), 'attestkern-cov-t-')));
  }

  public dispose(): void {
    rmSync(this.path, { recursive: true, force: true });
  }
}

const eventsOf = (sessionId: string, ids: readonly string[]): SessionEvent[] =>
  ids.map((id, index) => ({
    id,
    sessionId,
    timestamp: '2026-01-01T00:00:00.000Z',
    type: 'system',
    seq: index,
    payload: { index },
  }));

const eventOf = (sessionId: string, id: string, index: number): SessionEvent => ({
  id,
  sessionId,
  timestamp: '2026-01-01T00:00:00.000Z',
  type: 'system',
  seq: index,
  payload: { index },
});

test('jsonlStorage：save/load/listSessions 往返 + 摘要旁路', async () => {
  const temp = TempDir.create();
  try {
    const storage = new JsonlStorage(temp.path);
    assert.equal(storage.name, 'jsonl');
    assert.equal(storage.atomicAppend, true);
    assert.equal(storage.location, temp.path);
    assert.deepEqual(await storage.listSessions(), []);

    const events = eventsOf('sess-1', ['e1', 'e2']);
    await storage.save('sess-1', events);
    assert.deepEqual(await storage.load('sess-1'), events);
    assert.deepEqual(await storage.listSessions(), ['sess-1']);
    assert.equal(existsSync(join(temp.path, 'sess-1.jsonl.summary.json')), true);

    await storage.withSessionLock('sess-1', async () => undefined);

    const missing = await storage.load('absent');
    assert.deepEqual(missing, []);
  } finally {
    temp.dispose();
  }
});

test('jsonlStorage：append 前缀匹配 / 空尾 / 错位抛错', async () => {
  const temp = TempDir.create();
  try {
    const storage = new JsonlStorage(temp.path);
    const two = eventsOf('s', ['a', 'b']);
    await storage.save('s', two);

    await storage.append('s', two, 2);
    const three = eventsOf('s', ['a', 'b', 'c']);
    await storage.append('s', three, 2);
    assert.deepEqual(await storage.load('s'), three);

    await assert.rejects(() => storage.append('s', three, -1), /前缀条数无效/u);
    await assert.rejects(() => storage.append('s', three, 4), /前缀条数无效/u);
    await assert.rejects(() => storage.append('s', two, 1), /前缀与已保存会话不符/u);

    const changed = [eventOf('s', 'a', 0), eventOf('s', 'x', 1), eventOf('s', 'c', 2)];
    await assert.rejects(() => storage.append('s', changed, 2), /前缀与已保存会话不符/u);
  } finally {
    temp.dispose();
  }
});

test('jsonlStorage：外部追加的完整行仍判前缀不符；撕裂尾行自愈（2026-12-12 CR5 语义）', async () => {
  const temp = TempDir.create();
  try {
    const storage = new JsonlStorage(temp.path);
    const base = eventsOf('s', ['a', 'b']);
    await storage.save('s', base);
    const file = join(temp.path, 's.jsonl');

    const extra = eventOf('s', 'c', 2);
    writeFileSync(file, `${readFileSync(file, 'utf8')}${JSON.stringify(extra)}\n`, 'utf8');
    await assert.rejects(() => storage.append('s', base, 2), /前缀与已保存会话不符/u);

    // 撕裂尾行（尾部无换行）：现在在锁内自愈为 tombstone，历史保留、追加可继续。
    const truncated = readFileSync(file, 'utf8').trimEnd();
    writeFileSync(file, truncated, 'utf8');
    await storage.append('s', base, 2);
    const healed = await storage.load('s');
    assert.deepEqual(healed.map((event) => event.id), ['a', 'b']);
    assert.match(readFileSync(file, 'utf8'), /"kind":"torn"/u);
  } finally {
    temp.dispose();
  }
});

test('jsonlStorage：归档副本可 load；不可读文件抛错不是空历史', async () => {
  const temp = TempDir.create();
  try {
    const storage = new JsonlStorage(temp.path);
    const archived = eventsOf('cold', ['c1']);
    const archivedFile = sessionArchives.archivedFileOf(temp.path, 'cold');
    mkdirSync(SessionArchiveLayout.archiveDirOf(temp.path), { recursive: true });
    writeFileSync(archivedFile, `${JSON.stringify(archived[0])}\n`, 'utf8');
    assert.deepEqual(await storage.load('cold'), archived);

    const blocked = join(temp.path, 'blocked.jsonl');
    mkdirSync(blocked);
    await assert.rejects(() => storage.load('blocked'), /会话存档不可读取/u);
  } finally {
    temp.dispose();
  }
});

test('jsonlStorage：损坏行在前缀校验时抛错（当前实现严格模式）', async () => {
  const temp = TempDir.create();
  try {
    const storage = new JsonlStorage(temp.path);
    const base = eventsOf('s', ['a']);
    await storage.save('s', base);
    const file = join(temp.path, 's.jsonl');
    writeFileSync(file, `not-json\n${readFileSync(file, 'utf8')}`, 'utf8');
    await assert.rejects(() => storage.append('s', base, 1), /包含损坏事件/u);
  } finally {
    temp.dispose();
  }
});

const attachmentOf = (name: string, mediaType: string, data?: string): FileAttachment => ({
  name,
  mediaType,
  ...(data === undefined ? {} : { data }),
});

test('attachmentSpiller：小附件原样返回；大附件落盘为相对 path 并去 data', async () => {
  const temp = TempDir.create();
  try {
    const spiller = new SessionAttachmentSpiller(temp.path);
    const small = [attachmentOf('a.txt', 'text/plain', 'small')];
    assert.equal(await spiller.spillFiles('s', small), small);

    const big = 'A'.repeat(MEMORY_SPILL_THRESHOLD_CHARS + 10);
    const spilled = await spiller.spillFiles('s', [attachmentOf('a.png', 'image/png', big)]);
    assert.equal(spilled[0]?.data, undefined);
    assert.match(spilled[0]?.path ?? '', /^attachments\/[0-9a-f]{64}\.png$/u);
    assert.equal(readdirSync(join(temp.path, 'attachments')).length, 1);
  } finally {
    temp.dispose();
  }
});

test('attachmentSpiller：sanitize 阈值 / 缓存 / 扩展名回落', async () => {
  const temp = TempDir.create();
  try {
    const spiller = new SessionAttachmentSpiller(temp.path);
    const plain = eventOf('s', 'plain', 0);
    assert.equal(await spiller.sanitize('s', plain), plain);

    const smallEvent: SessionEvent = {
      ...eventOf('s', 'small', 1),
      payload: { files: [attachmentOf('x.txt', 'text/plain', 'tiny')] },
    };
    assert.equal(await spiller.sanitize('s', smallEvent), smallEvent);

    const big = 'A'.repeat(SPILL_THRESHOLD_CHARS + 10);
    const bigEvent: SessionEvent = {
      ...eventOf('s', 'big', 2),
      payload: {
        files: [
          attachmentOf('photo.bin', 'application/x-unknown', big),
          attachmentOf('doc.txt', 'text/plain', big),
          attachmentOf('noext', 'image/webp', big),
        ],
      },
    };
    const sanitized = await spiller.sanitize('s', bigEvent);
    assert.equal(await spiller.sanitize('s', bigEvent), sanitized);
    const files = (sanitized.payload as { files: readonly FileAttachment[] }).files;
    assert.match(files[0]?.path ?? '', /\.bin$/u);
    assert.match(files[1]?.path ?? '', /\.txt$/u);
    assert.match(files[2]?.path ?? '', /\.webp$/u);
    assert.equal(bigEvent.payload === sanitized.payload, false);
  } finally {
    temp.dispose();
  }
});

test('sqliteStorage：内存库 save/load/append/listSessions', async () => {
  const storage = new SqliteStorage(':memory:');
  try {
    assert.equal(storage.name, 'sqlite');
    assert.equal(storage.atomicAppend, true);
    assert.deepEqual(await storage.listSessions(), []);
    const events = eventsOf('s', ['a', 'b']);
    await storage.save('s', events);
    assert.deepEqual(await storage.load('s'), events);
    await storage.append('s', eventsOf('s', ['a', 'b']), 2);
    const three = eventsOf('s', ['a', 'b', 'c']);
    await storage.append('s', three, 2);
    assert.deepEqual(await storage.load('s'), three);
    assert.deepEqual(await storage.listSessions(), ['s']);
    await storage.withSessionLock('s', async () => undefined);
  } finally {
    storage.close();
  }
});

test('sqliteStorage：追加前缀不符 / 链尾不符都抛错（事务回滚）', async () => {
  const storage = new SqliteStorage(':memory:');
  try {
    const two = eventsOf('s', ['a', 'b']);
    await storage.save('s', two);
    await assert.rejects(() => storage.append('s', two, 1), /sqlite 追加前缀不符/u);
    await assert.rejects(() => storage.append('s', two, 9), /sqlite 追加前缀不符/u);
    await assert.rejects(
      () => storage.append('s', [eventOf('s', 'a', 0), eventOf('s', 'x', 1), eventOf('s', 'c', 2)], 2),
      /sqlite 追加前缀的链尾与会话历史不符/u,
    );
    assert.deepEqual(await storage.load('s'), two);
  } finally {
    storage.close();
  }
});

test('sqliteStorage：坏行抛错（fail-closed）；文件库路径加锁可用', async () => {
  const temp = TempDir.create();
  try {
    const file = join(temp.path, 'db.sqlite');
    const storage = new SqliteStorage(file);
    try {
      await storage.save('s', eventsOf('s', ['a']));
      await storage.withSessionLock('s', async () => undefined);
      storage.close();

      const require = createRequire(import.meta.url);
      const { DatabaseSync } = require('node:sqlite') as {
        DatabaseSync: new (path: string) => {
          prepare: (sql: string) => { run: (...args: unknown[]) => void };
          close: () => void;
        };
      };
      const raw = new DatabaseSync(file);
      raw.prepare('INSERT INTO events (session_id, seq, data) VALUES (?, ?, ?)').run(
        's',
        1,
        '{bad json',
      );
      raw.close();

      const reopened = new SqliteStorage(file);
      try {
        await assert.rejects(() => reopened.load('s'), /SQLite 会话存档包含损坏事件/u);
      } finally {
        reopened.close();
      }
    } finally {
      // 失败路径下也保证句柄关闭。
    }
  } finally {
    temp.dispose();
  }
});
