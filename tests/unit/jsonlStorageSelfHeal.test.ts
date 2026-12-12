/**
 * JSONL 会话存档的撕裂尾行自愈（2026-12-12 CR5 P1 / R5-p24-1）。
 *
 * 判据：
 *  - `append` 在**锁内**、读/前缀校验之前自愈（截断残行 + tombstone），历史一行不丢；
 *  - 上一次追加只写完若干完整行就崩溃时，追加采纳已落盘前缀，不重写、不重复；
 *  - `load` 对尾字节非换行的半截同样自愈（锁外只读判定 + 锁内修复），tombstone 跳过；
 *  - 拿不到修复锁 ⇒ fail-closed（STORAGE_CORRUPT + 可行动文案），不返回残行历史；
 *  - **文件中间**的坏行仍是 STORAGE_CORRUPT（自愈只覆盖「尾被截断」）。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { DurableJsonlAppender } from '../../src/kernel/util/durableJsonlAppender.ts';
import { JsonlStorage } from '../../src/kernel/adapters/storage/jsonlStorage.ts';
import { ErrorCode, AttestError } from '../../src/contracts/errors/attestError.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

const eventOf = (id: string, seq: number): SessionEvent => ({
  id,
  type: 'user',
  sessionId: 'session',
  timestamp: '2026-12-12T00:00:00.000Z',
  seq,
  payload: { content: id },
});

const linesOf = (events: readonly SessionEvent[]): string =>
  events.map((event) => `${JSON.stringify(event)}\n`).join('');

const withDir = async (body: (dir: string) => Promise<void>): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-jsonl-heal-'));
  try {
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('append：撕裂尾行在锁内自愈（截断 + tombstone），随后追加成功且历史不丢', async () => {
  await withDir(async (dir) => {
    const file = join(dir, 'session.jsonl');
    const first = eventOf('e1', 0);
    const second = eventOf('e2', 1);
    const third = eventOf('e3', 2);
    writeFileSync(file, `${linesOf([first, second])}{"id":"tor`, 'utf8');

    await new JsonlStorage(dir).append('session', [first, second, third], 2);

    const loaded = await new JsonlStorage(dir).load('session');
    assert.deepEqual(loaded.map((event) => event.id), ['e1', 'e2', 'e3'], '完好历史与新增事件都在');
    const rows = readFileSync(file, 'utf8').split('\n').filter((line) => line !== '');
    assert.equal(rows.filter((line) => DurableJsonlAppender.isTombstone(line)).length, 1, '残行被一条 tombstone 取代');
    assert.equal(readFileSync(file, 'utf8').includes('{"id":"tor'), false, '残行字节不得留在存档里');
  });
});

test('append：上一次只写完若干完整行 ⇒ 采纳已落盘前缀，既不重复也不丢', async () => {
  await withDir(async (dir) => {
    const seeded = [eventOf('e1', 0), eventOf('e2', 1), eventOf('e3', 2)];
    const fresh = eventOf('e4', 3);
    writeFileSync(join(dir, 'session.jsonl'), `${linesOf(seeded)}{"id":"e4","s`, 'utf8');

    // 调用方以为只落盘了 1 条（崩溃前的那次追加已写完 e2/e3 的全部行）。
    await new JsonlStorage(dir).append('session', [...seeded, fresh], 1);

    const loaded = await new JsonlStorage(dir).load('session');
    assert.deepEqual(loaded.map((event) => event.id), ['e1', 'e2', 'e3', 'e4'], '不得出现重复事件');
  });
});

test('load：尾字节非换行的半截自愈（锁外判定 + 锁内修复），不把半截当历史', async () => {
  await withDir(async (dir) => {
    const file = join(dir, 'session.jsonl');
    writeFileSync(file, `${linesOf([eventOf('e1', 0)])}{"id":"e2`, 'utf8');

    const loaded = await new JsonlStorage(dir).load('session');
    assert.deepEqual(loaded.map((event) => event.id), ['e1']);
    assert.equal(readFileSync(file, 'utf8').endsWith('\n'), true, '自愈后存档必须以换行收尾');
    assert.equal(
      readFileSync(file, 'utf8').split('\n').filter((line) => DurableJsonlAppender.isTombstone(line)).length,
      1,
    );
  });
});

test('load：拿不到修复锁 ⇒ fail-closed（STORAGE_CORRUPT + 可行动文案），不返回残行历史', async () => {
  await withDir(async (dir) => {
    const file = join(dir, 'session.jsonl');
    writeFileSync(file, `${linesOf([eventOf('e1', 0)])}{"id":"e2`, 'utf8');
    // 手工立一把「未过期」的租约锁：模拟另一个写者正在追加。
    mkdirSync(`${file}.lock`);
    writeFileSync(
      join(`${file}.lock`, 'owner.json'),
      JSON.stringify({ token: 1, at: Date.now(), pid: process.pid, host: 'test' }),
      'utf8',
    );

    await assert.rejects(new JsonlStorage(dir).load('session'), (error: unknown) => {
      assert.ok(error instanceof AttestError);
      assert.equal(error.code, ErrorCode.STORAGE_CORRUPT);
      assert.match(error.message, /拿不到修复锁/u);
      assert.match(error.message, /重试加载/u);
      return true;
    });
    assert.equal(readFileSync(file, 'utf8').includes('{"id":"e2'), true, '不得擅自改动别人正在写的存档');
  });
});

test('中间坏行仍然拒绝：load 与 append 都抛 STORAGE_CORRUPT（自愈只覆盖尾被截断）', async () => {
  await withDir(async (dir) => {
    const file = join(dir, 'session.jsonl');
    const first = eventOf('e1', 0);
    const second = eventOf('e2', 1);
    writeFileSync(file, `${linesOf([first])}not-json\n${JSON.stringify(second)}\n`, 'utf8');

    const storage = new JsonlStorage(dir);
    await assert.rejects(storage.load('session'), (error: unknown) => {
      assert.ok(error instanceof AttestError);
      assert.equal(error.code, ErrorCode.STORAGE_CORRUPT);
      return true;
    });
    await assert.rejects(
      storage.append('session', [first, second, eventOf('e3', 2)], 2),
      /损坏事件/u,
    );
  });
});
