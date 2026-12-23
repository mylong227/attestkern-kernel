/**
 * 账本撕裂尾行恢复（M48）：此前掉电半截写入会让回执链/授权台账/遥测链永久砖死或粘连坏行；
 * 现在 DurableJsonlAppender 自愈为 tombstone，消费方跳过并如实继续——
 * 完好历史保留、残行内容如实记为丢失（不静默粘连）、链可续写、verify 不再永久红。
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { ReceiptChain } from '../../src/kernel/receipts/receiptChain.ts';
import { AuthorizationLedger } from '../../src/kernel/receipts/authorizationLedger.ts';
import { JsonlRuntimeTelemetry } from '../../src/kernel/governance/telemetry/jsonlRuntimeTelemetry.ts';
import { DurableJsonlAppender } from '../../src/kernel/util/durableJsonlAppender.ts';

const workspace = async (): Promise<string> => mkdtemp(join(tmpdir(), 'attestkern-torn-'));

test('回执链：撕裂尾行存档不再砖死 adopt/export（完好历史保留 + tombstone + 续链）', async () => {
  const root = await workspace();
  const chainPath = join(root, 'chain.jsonl');
  const first = new ReceiptChain({ issuerId: 'iss-1', persistPath: chainPath });
  await first.append({
    sessionId: 'sess-1',
    action: { kind: 'tool_call', toolName: 'read_file', argsDigest: 'd'.repeat(64), ok: true },
  });
  await first.append({
    sessionId: 'sess-1',
    action: { kind: 'tool_call', toolName: 'write_file', argsDigest: 'e'.repeat(64), ok: true },
  });
  const healthy = await readFile(chainPath, 'utf8');
  assert.equal(healthy.split('\n').filter((line) => line !== '').length, 2);
  // 模拟掉电：第二条 receipt 半截写入（撕掉行尾 3 字节）。
  await writeFile(chainPath, healthy.slice(0, -3), 'utf8');

  // 接管 + 续链：此前 JSON.parse 抛错永久拒绝启动；现在完好第一条保留、残行成 tombstone。
  const resumed = new ReceiptChain({ issuerId: 'iss-1', persistPath: chainPath, previousPath: chainPath });
  assert.equal(resumed.length(), 1);
  const receipt = await resumed.append({
    sessionId: 'sess-1',
    action: { kind: 'tool_call', toolName: 'read_dir', argsDigest: 'f'.repeat(64), ok: true },
  });
  assert.equal(receipt.payload.seq, 2);
  const exported = resumed.export();
  assert.equal(exported.length, 2);
  const text = await readFile(chainPath, 'utf8');
  const tombstones = text.split('\n').filter((line) => DurableJsonlAppender.isTombstone(line)).length;
  assert.equal(tombstones, 1);
});

test('回执链：长驻实例遇到他进程撕裂尾行 → 下一次 append 自愈（不必重启）', async () => {
  const root = await workspace();
  const chainPath = join(root, 'chain-live.jsonl');
  const live = new ReceiptChain({ issuerId: 'iss-live', persistPath: chainPath });
  await live.append({
    sessionId: 'sess-live',
    action: { kind: 'tool_call', toolName: 'read_file', argsDigest: 'a'.repeat(64), ok: true },
  });
  const healthy = await readFile(chainPath, 'utf8');
  // 另一进程（CLI/桌面/子进程）掉电：尾部写入半截行为。构造期自愈已过，本实例仍在运行。
  await writeFile(chainPath, `${healthy}{"payload":{"receiptId":"half`, 'utf8');
  const receipt = await live.append({
    sessionId: 'sess-live',
    action: { kind: 'tool_call', toolName: 'write_file', argsDigest: 'b'.repeat(64), ok: true },
  });
  assert.equal(receipt.payload.seq, 2);
  const text = await readFile(chainPath, 'utf8');
  assert.equal(text.split('\n').filter((line) => DurableJsonlAppender.isTombstone(line)).length, 1);
  assert.equal(live.length(), 2);
  assert.equal(live.export().length, 2);
});

test('授权台账：撕裂尾行重放不炸 + 完好条目语义保留 + 新签发正常', async () => {
  const root = await workspace();
  const path = join(root, 'auth.jsonl');
  const first = AuthorizationLedger.open(path, () => Date.parse('2026-11-12T00:00:10.000Z'));
  const make = (id: string): { decisionId: string; requestDigest: string; policySnapshotHash: string } => ({
    decisionId: `dec:${id}`,
    requestDigest: 'a'.repeat(64),
    policySnapshotHash: 'b'.repeat(64),
  });
  const tokenA = first.issue({ ...make('a'), now: new Date('2026-11-12T00:00:00.000Z') });
  first.consume(
    tokenA.authorizationId,
    make('a').requestDigest,
    make('a').policySnapshotHash,
    new Date('2026-11-12T00:00:10.000Z'),
  );
  const tokenB = first.issue({ ...make('b'), now: new Date('2026-11-12T00:00:05.000Z') });
  void tokenB;
  const raw = await readFile(path, 'utf8');
  assert.equal(raw.split('\n').filter((line) => line !== '').length, 3);
  await writeFile(path, raw.slice(0, -2), 'utf8'); // 第三行（issue B）半截写入。

  const resumed = AuthorizationLedger.open(path, () => Date.parse('2026-11-12T00:00:20.000Z'));
  // A 的已消费语义保留（不因自愈复活）。
  const reused = resumed.consume(
    tokenA.authorizationId,
    make('a').requestDigest,
    make('a').policySnapshotHash,
    new Date('2026-11-12T00:00:20.000Z'),
  );
  assert.equal(reused.ok, false);
  // B 的 issue 行被撕 ⇒ 丢失（tombstone 如实记账）；重新签发同 id 不炸（重放口径一致）。
  const reIssued = resumed.issue({ ...make('b'), now: new Date('2026-11-12T00:00:15.000Z') });
  const consumed = resumed.consume(
    reIssued.authorizationId,
    make('b').requestDigest,
    make('b').policySnapshotHash,
    new Date('2026-11-12T00:00:20.000Z'),
  );
  assert.equal(consumed.ok, true);
});

test('遥测链：撕裂尾行后追加 → verify 不再永久红（tombstone 不参与链判定）', async () => {
  const root = await workspace();
  const path = join(root, 'runtime-telemetry.log');
  const first = new JsonlRuntimeTelemetry({ path });
  first.record({ id: 'obs-1', kind: 'cycle', operator: 'probe', configSnapshot: {}, metrics: { a: 1 }, provenance: 'production' });
  const raw = await readFile(path, 'utf8');
  // 此前：残行 + 新行粘连成坏行，resumeChain 读不到，verify 从此 broken。
  await writeFile(path, raw.slice(0, -2), 'utf8');

  const resumed = new JsonlRuntimeTelemetry({ path });
  const seq = resumed.record({ id: 'obs-2', kind: 'cycle', operator: 'probe', configSnapshot: {}, metrics: { b: 2 }, provenance: 'production' });
  // 第一条观测随残行丢失（如实：掉电窗口），链从 tombstone 后重起并保持连续可校验。
  assert.equal(seq, 1);
  const report = resumed.verify();
  assert.equal(report.ok, true);
  assert.equal(report.count, 1);
});
