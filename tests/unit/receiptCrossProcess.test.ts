/**
 * 回执链跨进程追加：两个实例指向同一存档时必须接成单一线性链，不得各自以旧链尾分叉。
 *
 * 回归：旧实现只有进程内 promise 队列，CLI 与桌面同 workspace 时各自以启动时的
 * count/tailHash 追加 ⇒ 同 seq、同前驱双写，链分叉且复核报 SEQ_GAP。
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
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

test('CR2 M4：前缀被整体重写后再追加必须 fail-closed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-receipt-rewrite-'));
  const persistPath = join(dir, 'receipts.jsonl');
  const chain = new ReceiptChain({ issuerId: 'issuer-rw', persistPath });
  await chain.append({ sessionId: 's', action: action(1) });
  await chain.append({ sessionId: 's', action: action(2) });
  const lines = (await readFile(persistPath, 'utf8'))
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== '');
  const target = JSON.parse(lines[1] ?? '{}') as ActionReceipt;
  const rewritten = {
    ...target,
    payload: { ...target.payload, action: { ...target.payload.action, argsDigest: 'evil' } },
  };
  lines[1] = JSON.stringify(rewritten);
  // 追加一条新行，使「磁盘比内存长」并触发前缀复核（旧实现只比条数 ⇒ 直接接管）。
  const third = {
    ...rewritten,
    payload: { ...rewritten.payload, seq: 3, previousReceiptHash: ReceiptChain.hashOf(rewritten.payload) },
  };
  lines.push(JSON.stringify(third));
  await writeFile(persistPath, `${lines.join('\n')}\n`, 'utf8');
  await assert.rejects(
    () => chain.append({ sessionId: 's', action: action(4) }),
    /链尾|改写|前缀/u,
  );
});

test('CR3：等长改写前缀中间行（链尾字节不变）再追加必须 fail-closed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-receipt-middle-'));
  const persistPath = join(dir, 'receipts.jsonl');
  const chain = new ReceiptChain({ issuerId: 'issuer-mid', persistPath });
  await chain.append({ sessionId: 's', action: action(1) });
  await chain.append({ sessionId: 's', action: action(2) });
  await chain.append({ sessionId: 's', action: action(3) });
  const lines = (await readFile(persistPath, 'utf8'))
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== '');
  // 只改第 1 行（最后一行字节完全不变 ⇒ 只锚链尾的旧实现会放行）。
  const first = JSON.parse(lines[0] ?? '{}') as ActionReceipt;
  const rewritten = {
    ...first,
    payload: { ...first.payload, action: { ...first.payload.action, argsDigest: 'evil' } },
  };
  lines[0] = JSON.stringify(rewritten);
  await writeFile(persistPath, `${lines.join('\n')}\n`, 'utf8');
  await assert.rejects(
    () => chain.append({ sessionId: 's', action: action(4) }),
    /链结构不符|改写过前缀/u,
  );
});
