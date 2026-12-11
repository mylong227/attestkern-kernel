/**
 * DurableJsonlAppender（M48 账本可靠性基建）：撕裂尾行自愈、fsync 追加、读三分类、tombstone 判定。
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { DurableJsonlAppender } from '../../src/kernel/util/durableJsonlAppender.ts';

const workspace = async (): Promise<string> => mkdtemp(join(tmpdir(), 'attestkern-durable-'));

test('DurableJsonlAppender：追加即换行结尾；连续追加行完整', async () => {
  const root = await workspace();
  const path = join(root, 'ledger.jsonl');
  const appender = new DurableJsonlAppender(path);
  appender.appendSync('{"a":1}');
  appender.appendSync('{"b":2}');
  const text = await readFile(path, 'utf8');
  assert.equal(text, '{"a":1}\n{"b":2}\n');
});

test('DurableJsonlAppender：撕裂尾行（无换行结尾）→ 自愈 tombstone + 后续行完整', async () => {
  const root = await workspace();
  const path = join(root, 'ledger.jsonl');
  await writeFile(path, '{"a":1}\n{"b":2}\n{"to', 'utf8');
  const appender = new DurableJsonlAppender(path);
  const report = appender.appendSync('{"c":3}');
  assert.equal(report.repaired, true);
  assert.ok(report.bytesLost > 0);
  const text = await readFile(path, 'utf8');
  const lines = text.split('\n').filter((line) => line !== '');
  // 完好两行 + 1 条 tombstone（替代被撕的残行）+ 新追加行。
  assert.equal(lines.length, 4);
  assert.equal(lines[0], '{"a":1}');
  assert.equal(lines[1], '{"b":2}');
  // 残行被 tombstone 取代：机器可识别 + 保留丢失字节数。
  assert.equal(DurableJsonlAppender.isTombstone(lines[2] ?? ''), true);
  assert.equal(lines[3], '{"c":3}');
  // 再次追加不再报告撕裂（幂等修复）。
  const second = appender.appendSync('{"d":4}');
  assert.equal(second.repaired, false);
});

test('DurableJsonlAppender：整文件都是残行（无换行）→ 全量截断 + tombstone', async () => {
  const root = await workspace();
  const path = join(root, 'ledger.jsonl');
  await writeFile(path, 'half-written-no-newline', 'utf8');
  const appender = new DurableJsonlAppender(path);
  const report = appender.appendSync('{"ok":1}');
  assert.equal(report.repaired, true);
  const text = await readFile(path, 'utf8');
  const lines = text.split('\n').filter((line) => line !== '');
  assert.equal(lines.length, 2);
  assert.equal(DurableJsonlAppender.isTombstone(lines[0] ?? ''), true);
  assert.equal(lines[1], '{"ok":1}');
});

test('DurableJsonlAppender：撕裂长行（>4KiB 尾窗）→ 只丢残行、完好历史保留（二轮审查 P1 回归）', async () => {
  const root = await workspace();
  const path = join(root, 'long-line.jsonl');
  // 100 条完好短行 + 一条 16 KiB 的合法长行（尾窗 4096 看不到任何历史换行之外的东西之外
  // 的场景被修复前会 truncate 到 0 销毁整本账）。
  const appender = new DurableJsonlAppender(path);
  for (let i = 0; i < 100; i += 1) {
    appender.appendSync(JSON.stringify({ n: i }));
  }
  const longLine = JSON.stringify({ big: 'x'.repeat(16 * 1024) });
  appender.appendSync(longLine);
  const healthy = await readFile(path, 'utf8');
  await writeFile(path, healthy.slice(0, -40), 'utf8'); // 长行被撕掉尾部 40 字节。
  const healed = new DurableJsonlAppender(path);
  const report = healed.appendSync('{"final":true}');
  assert.equal(report.repaired, true);
  const lines = healed.readSync();
  const tombstones = lines.filter((line) => DurableJsonlAppender.isTombstone(line)).length;
  // 二轮修复前：4096 尾窗无换行 ⇒ truncate(0) 销毁全部 101 行。
  assert.equal(tombstones, 1, 'exactly one tombstone replaces the torn long line');
  assert.ok(lines.length >= 102, `history must survive: ${String(lines.length)} lines`);
  assert.equal(JSON.parse(lines[0] ?? '{}').n, 0, 'first record intact');
  assert.equal(lines.at(-1), '{"final":true}');
});

test('DurableJsonlAppender：读三分类——ENOENT 为空账、EBUSY 类错误上抛、正常读出行', async () => {
  const root = await workspace();
  const missing = new DurableJsonlAppender(join(root, 'absent.jsonl'));
  assert.deepEqual(missing.readSync(), []);

  const appender = new DurableJsonlAppender(join(root, 'ledger.jsonl'));
  appender.appendSync('{"x":1}');
  assert.deepEqual(appender.readSync(), ['{"x":1}']);

  // 目录路径（EISDIR，非 ENOENT）必须上抛而不是当空账。
  const dirAppender = new DurableJsonlAppender(root);
  assert.throws(() => dirAppender.readSync(), (error: NodeJS.ErrnoException) => error.code === 'EISDIR');
});

test('DurableJsonlAppender：isTombstone 只认 kind:"torn" 的 JSON 行', async () => {
  assert.equal(DurableJsonlAppender.isTombstone('{"kind":"torn","at":"2026-11-12T00:00:00.000Z","bytes":3}'), true);
  assert.equal(DurableJsonlAppender.isTombstone('{"kind":"issue"}'), false);
  assert.equal(DurableJsonlAppender.isTombstone('not json'), false);
  assert.equal(DurableJsonlAppender.isTombstone('null'), false);
});

test('DurableJsonlAppender：写失败 fail-closed（目录级路径上抛）', async () => {
  const root = await workspace();
  const appender = new DurableJsonlAppender(root);
  assert.throws(() => appender.appendSync('{"x":1}'));
});

test('DurableJsonlAppender：父目录自动创建', async () => {
  const root = await workspace();
  const path = join(root, 'nested', 'deep', 'ledger.jsonl');
  const appender = new DurableJsonlAppender(path);
  appender.appendSync('{"ok":true}');
  const info = await stat(path);
  assert.ok(info.isFile());
});
