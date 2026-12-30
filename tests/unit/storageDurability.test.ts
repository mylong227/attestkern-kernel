/**
 * 存储耐久性判据（2026-11-08 审计）：
 *  - P1：五处手写 tmp+rename 收敛到 `AtomicFileWriter`（唯一临时名 + rename 重试）；
 *  - P2：SQLite load 单行损坏不再拖垮整会话；
 *  - P3：JSONL 首行 BOM 不再吃掉第一条事件；SQLite KV 前缀 `_`/`%` 按字面匹配；
 *  - P1：并发写同一目标后文件仍是完整可解析的。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'vitest';

import { atomicFileWriter } from '../../src/kernel/util/concurrency/atomicFileWriter.ts';
import { JsonFileKv } from '../../src/kernel/adapters/kv/jsonFileKv.ts';
import { MemoryKv } from '../../src/kernel/adapters/kv/memoryKv.ts';
import { SqliteKv } from '../../src/kernel/adapters/kv/sqliteKv.ts';
import { JsonlStorage } from '../../src/kernel/adapters/storage/jsonlStorage.ts';
import { SqliteStorage } from '../../src/kernel/adapters/storage/sqliteStorage.ts';
import { JsonlBoundedLog } from '../../src/kernel/adapters/memory/jsonlBoundedLog.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

const eventOf = (id: string, content: string): SessionEvent => ({
  id,
  type: 'user',
  sessionId: 's',
  timestamp: new Date(0).toISOString(),
  payload: { content },
});

/** 模拟一次 Windows 上可重试的 rename 占用错误。 */
const permissionError = (): NodeJS.ErrnoException =>
  Object.assign(new Error('simulated EPERM'), { code: 'EPERM' });

/** node:sqlite 的最小测试用形状（避免 `any`）。 */
interface SqliteTestDatabase {
  prepare(sql: string): { run(...params: unknown[]): unknown };
  close(): void;
}

const openSqliteDirect = (path: string): SqliteTestDatabase => {
  const mod = createRequire(import.meta.url)('node:sqlite') as unknown as {
    DatabaseSync: new (file: string) => SqliteTestDatabase;
  };
  return new mod.DatabaseSync(path);
};

describe('AtomicFileWriter（2026-11-08 审计 P1/P2）', () => {
  test('rename 一次性失败后按退避重试并成功（异步）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'attestkern-atomic-'));
    try {
      const target = join(dir, 'state.json');
      let attempts = 0;
      await atomicFileWriter.write(target, '完整内容', {
        beforeRenameAttempt: (attempt) => {
          attempts += 1;
          if (attempt === 0) throw permissionError();
        },
      });
      assert.equal(readFileSync(target, 'utf8'), '完整内容');
      assert.equal(attempts, 2, '第一次失败 + 第二次成功 = 两次 rename 尝试');
      assert.deepEqual(
        readdirSync(dir).filter((name) => name.endsWith('.tmp')),
        [],
        '成功后不得遗留临时文件',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('同步写入器同样带 rename 重试，且唯一临时名不残留', () => {
    const dir = mkdtempSync(join(tmpdir(), 'attestkern-atomic-sync-'));
    try {
      const target = join(dir, 'features.json');
      let attempts = 0;
      atomicFileWriter.writeSync(target, '{"ok":true}\n', {
        beforeRenameAttempt: (attempt) => {
          attempts += 1;
          if (attempt === 0) throw permissionError();
        },
      });
      assert.equal(readFileSync(target, 'utf8'), '{"ok":true}\n');
      assert.equal(attempts, 2);
      assert.deepEqual(
        readdirSync(dir).filter((name) => name.endsWith('.tmp')),
        [],
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('并发写同一目标：最终文件是其中一份完整内容，不是撕裂拼接', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'attestkern-atomic-race-'));
    try {
      const target = join(dir, 'same.txt');
      const payloads = ['A'.repeat(200_000), 'B'.repeat(200_000), 'C'.repeat(200_000)];
      await Promise.all(payloads.map((payload) => atomicFileWriter.write(target, payload)));
      const final = readFileSync(target, 'utf8');
      assert.ok(payloads.includes(final), '最终内容必须是完整的一份写入');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('JsonlStorage（2026-11-08 审计 P1/P3）', () => {
  test('并发 save 同一会话：落盘文件可解析且等于某一次完整保存', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'attestkern-jsonl-race-'));
    try {
      const storage = new JsonlStorage(dir);
      const first = [eventOf('a1', '甲'), eventOf('a2', '乙')];
      const second = [eventOf('b1', '一'), eventOf('b2', '二'), eventOf('b3', '三')];
      await Promise.all([storage.save('race', first), storage.save('race', second)]);
      const loaded = await new JsonlStorage(dir).load('race');
      const ids = loaded.map((event) => event.id);
      assert.ok(
        (ids.length === 2 && ids.join(',') === 'a1,a2') ||
          (ids.length === 3 && ids.join(',') === 'b1,b2,b3'),
        `必须读到完整的一份会话，实际：${ids.join(',')}`,
      );
      const text = readFileSync(join(dir, 'race.jsonl'), 'utf8');
      assert.ok(text.endsWith('\n'));
      for (const line of text.split('\n').filter((row) => row !== '')) {
        JSON.parse(line);
      }
      assert.deepEqual(
        readdirSync(dir).filter((name) => name.endsWith('.tmp')),
        [],
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('BOM 前缀不再吞掉第一条事件', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'attestkern-jsonl-bom-'));
    try {
      const storage = new JsonlStorage(dir);
      const events = [eventOf('first', '第一条'), eventOf('second', '第二条')];
      await storage.save('bom', events);
      const file = join(dir, 'bom.jsonl');
      writeFileSync(file, `\uFEFF${readFileSync(file, 'utf8')}`, 'utf8');
      const loaded = await new JsonlStorage(dir).load('bom');
      assert.deepEqual(
        loaded.map((event) => event.id),
        ['first', 'second'],
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('SqliteStorage（2026-11-08 审计 P2）', () => {
  test('close 幂等（CR 现状复核：端口契约要求重复调用不抛错）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'attestkern-sqlite-close-'));
    const storage = new SqliteStorage(join(dir, 'events.db'));
    try {
      await storage.save('s', [eventOf('e0', '零')]);
      storage.close();
      assert.doesNotThrow(() => storage.close());
      await assert.rejects(storage.listSessions(), /not open|closed|database/iu);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('损坏行使读取显式失败，保留原存档供恢复', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'attestkern-sqlite-bad-'));
    const dbPath = join(dir, 'events.db');
    const storage = new SqliteStorage(dbPath);
    try {
      const events = [eventOf('e0', '零'), eventOf('e1', '一'), eventOf('e2', '二')];
      await storage.save('s', events);
      const db = openSqliteDirect(dbPath);
      try {
        db.prepare('UPDATE events SET data = ? WHERE session_id = ? AND seq = ?').run(
          '{ not json',
          's',
          1,
        );
      } finally {
        db.close();
      }
      await assert.rejects(storage.load('s'), /损坏事件/u);

      // 合法 JSON 也必须符合事件结构。损坏行令锁内重入失败后，独立调用仍能再获得锁。
      const malformed = openSqliteDirect(dbPath);
      try {
        malformed.prepare('UPDATE events SET data = ? WHERE session_id = ? AND seq = ?').run('{}', 's', 1);
      } finally {
        malformed.close();
      }
      await assert.rejects(storage.withSessionLock('s', () => storage.load('s')), { code: 'STORAGE_CORRUPT' });

      const db2 = openSqliteDirect(dbPath);
      try {
        db2.prepare('UPDATE events SET data = ? WHERE session_id = ?').run('{ broken', 's');
      } finally {
        db2.close();
      }
      await assert.rejects(storage.load('s'), /损坏事件/u);
    } finally {
      storage.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('KV 前缀语义（2026-11-08 审计 P3）', () => {
  test('_ 与 % 按字面匹配：三后端 list 结果一致', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'attestkern-kv-prefix-'));
    try {
      const backends = [
        new MemoryKv(),
        new JsonFileKv(join(dir, 'kv.json')),
        new SqliteKv(join(dir, 'kv.db')),
      ];
      for (const kv of backends) {
        await kv.set('a_b', 'underscore');
        await kv.set('axb', 'wildcard-underscore');
        await kv.set('a%b', 'percent');
        await kv.set('ab', 'plain');
        assert.deepEqual(
          (await kv.list('a_')).map((entry) => entry.key),
          ['a_b'],
          `${kv.name} 的 a_ 前缀必须按字面匹配`,
        );
        assert.deepEqual(
          (await kv.list('a%')).map((entry) => entry.key),
          ['a%b'],
          `${kv.name} 的 a% 前缀必须按字面匹配`,
        );
        assert.deepEqual(
          (await kv.list('a')).map((entry) => entry.key),
          ['a%b', 'a_b', 'ab', 'axb'].sort(),
          `${kv.name} 空前缀语义保持一致`,
        );
        await kv.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('JsonlBoundedLog（2026-11-08 审计 P1）', () => {
  test('并发写同一文件：结果仍逐行可解析（固定 tmp 名会互相截断）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'attestkern-jsonlog-race-'));
    try {
      const isRow = (value: unknown): value is { n: number } =>
        typeof value === 'object' &&
        value !== null &&
        typeof (value as { n?: unknown }).n === 'number';
      const path = join(dir, 'rows.jsonl');
      const left = new JsonlBoundedLog<{ n: number }>(path, 10, isRow);
      const right = new JsonlBoundedLog<{ n: number }>(path, 10, isRow);
      await Promise.all([left.write([{ n: 1 }]), right.write([{ n: 2 }])]);
      const rows = await left.read();
      assert.ok(rows.length === 1 || rows.length === 2, '最后一份完整内容必须可解析');
      for (const row of rows) assert.ok(row.n === 1 || row.n === 2);
      const text = readFileSync(path, 'utf8');
      for (const line of text.split('\n').filter((row) => row !== '')) JSON.parse(line);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
