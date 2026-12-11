/**
 * 回执链跨进程追加：两个实例指向同一存档时必须接成单一线性链，不得各自以旧链尾分叉。
 *
 * 回归：旧实现只有进程内 promise 队列，CLI 与桌面同 workspace 时各自以启动时的
 * count/tailHash 追加 ⇒ 同 seq、同前驱双写，链分叉且复核报 SEQ_GAP。
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { ReceiptChain } from '../../src/index.ts';
import type { ActionReceipt } from '../../src/contracts/ports/receipts/actionReceipt.ts';
import type { ReceiptAction } from '../../src/contracts/ports/receipts/receiptPayload.ts';

const action = (n: number): ReceiptAction => ({
  kind: 'tool_call',
  toolName: 'probe',
  argsDigest: `digest-${String(n)}`,
  ok: true,
});

test('同一存档的两个实例交替追加仍是一条线性链', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-receipt-xproc-'));
  const persistPath = join(dir, 'receipts.jsonl');
  const a = new ReceiptChain({ issuerId: 'issuer-x', persistPath });
  const b = new ReceiptChain({ issuerId: 'issuer-x', persistPath });

  await a.append({ sessionId: 's', action: action(1) });
  // b 构造时存档为空；追加前必须先把 a 的 seq=1 接进链尾。
  await b.append({ sessionId: 's', action: action(2) });
  await a.append({ sessionId: 's', action: action(3) });

  const lines = (await readFile(persistPath, 'utf8'))
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as ActionReceipt);
  assert.deepEqual(lines.map((line) => line.payload.seq), [1, 2, 3]);
  let previous = '0'.repeat(64);
  for (const line of lines) {
    assert.equal(line.payload.previousReceiptHash, previous, '前驱哈希必须逐条相接');
    previous = ReceiptChain.hashOf(line.payload);
  }
  assert.equal(a.length(), 3);
  assert.equal(b.export().length, 3, 'export 前必须与存档对齐（别的进程已追加）');
});
