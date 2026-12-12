/**
 * 回执链内存有界但证据完整（2026-11-10 信息保全）。
 *
 * 持久化模式下内存只保留热窗口；`export()` 从存档重放全链，并用「条数 + 链尾哈希」
 * 双重校验拒绝残缺/被截断的存档。用户信息（回执本体）一条不丢。
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { ReceiptChain } from '../../src/kernel/receipts/receiptChain.ts';

test('回执链：内存热窗口有界，导出从存档重放全链且链序连续', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-receipt-chain-'));
  const path = join(root, 'receipts.jsonl');
  try {
    const chain = new ReceiptChain({ issuerId: 'bounded', persistPath: path, hotWindow: 10 });
    for (let i = 0; i < 100; i += 1) {
      await chain.append({
        sessionId: 's1',
        action: { kind: 'tool_call', toolName: 'nop', argsDigest: `d-${String(i)}`, ok: true },
      });
    }
    assert.equal(chain.length(), 100);
    assert.ok(chain.cachedCount() <= 10, `内存热窗口必须有界（实际 ${String(chain.cachedCount())}）`);
    assert.equal(chain.summary().receiptCount, 100);

    const exported = chain.export();
    assert.equal(exported.length, 100, '导出必须包含全部回执（信息不丢）');
    let previous = ReceiptChain.GENESIS;
    for (const [index, receipt] of exported.entries()) {
      assert.equal(receipt.payload.seq, index + 1);
      assert.equal(receipt.payload.previousReceiptHash, previous);
      previous = ReceiptChain.hashOf(receipt.payload);
    }
    assert.equal(chain.tailHash(), previous, '链尾必须与导出末条一致');

    // 跨重启：从存档**流式**接管（不物化全链数组）后仍只保留热窗口，且可继续追加。
    const reopened = new ReceiptChain({
      issuerId: 'bounded',
      persistPath: path,
      previousPath: path,
      hotWindow: 10,
    });
    assert.equal(reopened.length(), 100);
    assert.ok(reopened.cachedCount() <= 10);
    const next = await reopened.append({
      sessionId: 's1',
      action: { kind: 'tool_call', toolName: 'nop', argsDigest: 'd-100', ok: true },
    });
    assert.equal(next.payload.seq, 101);
    assert.equal(reopened.export().length, 101);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('回执链：存档被截断时 export fail-closed（不导出残缺审计包）', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-receipt-trunc-'));
  const path = join(root, 'receipts.jsonl');
  try {
    const chain = new ReceiptChain({ issuerId: 'trunc', persistPath: path, hotWindow: 2 });
    for (let i = 0; i < 5; i += 1) {
      await chain.append({
        sessionId: 's1',
        action: { kind: 'tool_call', toolName: 'nop', argsDigest: `d-${String(i)}`, ok: true },
      });
    }
    const lines = (await readFile(path, 'utf8')).split('\n').filter((line) => line !== '');
    await writeFile(path, `${lines.slice(0, 3).join('\n')}\n`, 'utf8');
    assert.throws(() => chain.export(), /不一致|残缺/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('回执链：存档被删除时拒绝续写（不得在丢失历史的文件上重建孤链）', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-receipt-missing-'));
  const path = join(root, 'receipts.jsonl');
  try {
    const chain = new ReceiptChain({ issuerId: 'missing', persistPath: path });
    await chain.append({
      sessionId: 's1',
      action: { kind: 'tool_call', toolName: 'nop', argsDigest: 'd-0', ok: true },
    });
    await rm(path, { force: true });
    await assert.rejects(
      () =>
        chain.append({
          sessionId: 's1',
          action: { kind: 'tool_call', toolName: 'nop', argsDigest: 'd-1', ok: true },
        }),
      /存档不存在/u,
    );
    assert.equal(chain.length(), 1, '拒绝续写不得推进内存链');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
