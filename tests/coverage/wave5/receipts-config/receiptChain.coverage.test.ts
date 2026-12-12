/**
 * 覆盖补测：`src/kernel/receipts/receiptChain.ts`（单 issuer 线性回执链）。
 *
 * 既有契约判据覆盖「并发线性 / 篡改检出 / 匿锚」；这里补**续链、持久化与导出**的每条
 * fail-closed 分支：
 *  - 空 issuer 拒绝构造；热窗口非法值回落默认；
 *  - `previous` / `previousPath` 接管：合法、空行/tombstone 跳过、坏 JSON、issuer 不符、
 *    seq 不连续、前驱不相接、receiptId 重复；
 *  - 追加：签名 / 锚定 / 保留期（链缺省与逐条覆盖）/ 委托绑定；签名失败的队列恢复；
 *  - 持久化：热窗口裁剪、跨实例对齐（另一进程已追加）、存档变短即拒写、坏行即抛；
 *  - 导出：内存克隆、空链、存档条数一致、链尾哈希被改写即拒导出；
 *  - 摘要与签名摘要（未注入 signer 时 fail-closed）。
 *
 * 临时目录前缀 `attestkern-cov-s-`。
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { ReceiptChain } from '../../../../src/kernel/receipts/receiptChain.ts';
import { ReceiptPrefixSignature } from '../../../../src/kernel/receipts/receiptChain/receiptPrefixSignature.ts';
import { DurableJsonlAppender } from '../../../../src/kernel/util/durableJsonlAppender.ts';
import type { ActionReceipt } from '../../../../src/contracts/ports/receipts/actionReceipt.ts';
import type { ReceiptAppendRequest } from '../../../../src/contracts/ports/receipts/receiptChainPort.ts';
import type { ReceiptSigner } from '../../../../src/kernel/receipts/receiptChain/receiptSigner.ts';

const FIXED_NOW = '2026-12-06T00:00:00.000Z';

/** 临时目录（afterAll 统一清理）。 */
const dirs: string[] = [];
const workspace = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-s-'));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

/** 追加请求。 */
const requestOf = (
  digest: string,
  extra: Omit<ReceiptAppendRequest, 'sessionId' | 'action'> = {},
): ReceiptAppendRequest => ({
  sessionId: 'sess-chain',
  action: { kind: 'tool_call', toolName: 'probe', argsDigest: digest, ok: true },
  ...extra,
});

/** Ed25519 签名端口（kid 固定）。 */
const signerOf = (kid = 'kid-1'): ReceiptSigner => {
  const { privateKey } = generateKeyPairSync('ed25519');
  return {
    kid,
    alg: 'EdDSA',
    sign: async (bytes) => sign(null, bytes, privateKey),
  };
};

/** 造一条回执链（固定时钟）。 */
const chainOf = (issuerId = 'issuer-main'): ReceiptChain =>
  new ReceiptChain({ issuerId, now: () => FIXED_NOW });

test('构造：issuerId 空白即拒绝；静态常量与初始状态', () => {
  assert.throws(() => new ReceiptChain({ issuerId: '  ' }), /非空 issuerId/u);
  const chain = chainOf();
  assert.equal(ReceiptChain.GENESIS, '0'.repeat(64));
  assert.equal(ReceiptChain.DEFAULT_HOT_WINDOW, 256);
  assert.equal(chain.length(), 0);
  assert.equal(chain.cachedCount(), 0);
  assert.equal(chain.tailHash(), ReceiptChain.GENESIS);
  assert.deepEqual(chain.summary(), {
    issuerId: 'issuer-main',
    receiptCount: 0,
    tailHash: ReceiptChain.GENESIS,
  });
});

test('追加：无签名/无锚时如实 null/[]，链逐条相接', async () => {
  const chain = chainOf();
  const first = await chain.append(requestOf('a'));
  const second = await chain.append(requestOf('b'));
  assert.equal(first.signature, null);
  assert.deepEqual(first.anchors, []);
  assert.equal(second.payload.seq, 2);
  assert.equal(second.payload.previousReceiptHash, ReceiptChain.hashOf(first.payload));
  assert.equal(chain.length(), 2);
  assert.equal(chain.tailHash(), ReceiptChain.hashOf(second.payload));
  assert.equal(chain.summary().receiptCount, 2);
});

test('追加：保留期（链缺省天数 / 逐条覆盖 / 都不承诺）与委托绑定', async () => {
  const chain = new ReceiptChain({
    issuerId: 'issuer-main',
    now: () => FIXED_NOW,
    retentionDays: 2,
  });
  const byDefault = await chain.append(requestOf('a'));
  assert.equal(
    Date.parse(byDefault.payload.retentionUntil ?? '') - Date.parse(FIXED_NOW),
    2 * 86_400_000,
  );

  const pinned = await chain.append(
    requestOf('b', { retentionUntil: '2030-01-01T00:00:00.000Z' }),
  );
  assert.equal(pinned.payload.retentionUntil, '2030-01-01T00:00:00.000Z');

  const bare = await chainOf().append(
    requestOf('c', { counterpartyBinding: { envelopeHash: 'e'.repeat(64) } }),
  );
  assert.equal(bare.payload.retentionUntil, undefined);
  assert.equal(bare.payload.counterpartyBinding?.envelopeHash, 'e'.repeat(64));
});

test('追加：签名与锚定端口都注入时如实落账', async () => {
  const anchored: string[] = [];
  const chain = new ReceiptChain({
    issuerId: 'issuer-main',
    now: () => FIXED_NOW,
    signer: signerOf(),
    anchor: {
      anchor: async (payloadHash) => {
        anchored.push(payloadHash);
        return [{ kind: 'rfc3161', anchoredAt: FIXED_NOW, token: 'dG9rZW4=' }];
      },
    },
  });
  const receipt = await chain.append(requestOf('a'));
  assert.equal(receipt.signature?.alg, 'EdDSA');
  assert.equal(receipt.signature?.version, 2);
  assert.equal(receipt.anchors.length, 1);
  assert.equal(anchored[0], ReceiptChain.hashOf(receipt.payload));
});

test('追加：签名抛错只让该次失败，队列继续服务后续追加', async () => {
  let calls = 0;
  const flaky: ReceiptSigner = {
    kid: 'kid-flaky',
    alg: 'EdDSA',
    sign: async () => {
      calls += 1;
      if (calls === 1) throw new Error('signer down');
      return new Uint8Array([1, 2, 3]);
    },
  };
  const chain = new ReceiptChain({ issuerId: 'issuer-main', signer: flaky });
  await assert.rejects(chain.append(requestOf('a')), /signer down/u);
  const recovered = await chain.append(requestOf('b'));
  assert.equal(recovered.payload.seq, 1, '失败的那次不推进链');
  assert.equal(chain.length(), 1);
});

test('previous 接管：合法链续接、空数组不接管', async () => {
  const source = chainOf();
  const receipts = [await source.append(requestOf('a')), await source.append(requestOf('b'))];
  const adopted = new ReceiptChain({ issuerId: 'issuer-main', previous: receipts });
  assert.equal(adopted.length(), 2);
  assert.equal(adopted.tailHash(), ReceiptChain.hashOf(receipts[1]!.payload));
  const appended = await adopted.append(requestOf('c'));
  assert.equal(appended.payload.seq, 3);

  const empty = new ReceiptChain({ issuerId: 'issuer-main', previous: [] });
  assert.equal(empty.length(), 0);
});

test('previous 接管：issuer / seq / 前驱 / 重复 id 四类不符都 fail-closed', async () => {
  const source = chainOf();
  const first = await source.append(requestOf('a'));
  const second = await source.append(requestOf('b'));
  const pair = [first, second];

  assert.throws(
    () => new ReceiptChain({ issuerId: 'issuer-other', previous: pair }),
    /issuerId .* ≠ 当前链/u,
  );

  const gapSecond: ActionReceipt = {
    ...second,
    payload: { ...second.payload, seq: 4, receiptId: 'gap-id' },
  };
  assert.throws(
    () => new ReceiptChain({ issuerId: 'issuer-main', previous: [first, gapSecond] }),
    /必须从 1 连续/u,
  );

  const brokenPrev: ActionReceipt = {
    ...second,
    payload: { ...second.payload, previousReceiptHash: 'f'.repeat(64) },
  };
  assert.throws(
    () => new ReceiptChain({ issuerId: 'issuer-main', previous: [first, brokenPrev] }),
    /不相接/u,
  );

  const duplicate: ActionReceipt = {
    ...second,
    payload: { ...second.payload, receiptId: first.payload.receiptId },
  };
  assert.throws(
    () => new ReceiptChain({ issuerId: 'issuer-main', previous: [first, duplicate] }),
    /receiptId 重复/u,
  );
});

test('previousPath 接管：空行与 tombstone 跳过，坏 JSON 拒绝启动', async () => {
  const dir = workspace();
  const path = join(dir, 'adopt.jsonl');
  const chain = new ReceiptChain({
    issuerId: 'issuer-main',
    now: () => FIXED_NOW,
    persistPath: path,
  });
  const first = await chain.append(requestOf('a'));
  const tombstone = JSON.stringify({ kind: DurableJsonlAppender.TOMBSTONE_KIND, at: 'x', bytes: 1 });
  appendFileSync(path, `\n${tombstone}\n`, 'utf8');

  const adopted = new ReceiptChain({ issuerId: 'issuer-main', previousPath: path });
  assert.equal(adopted.length(), 1);
  assert.equal(adopted.tailHash(), ReceiptChain.hashOf(first.payload));

  const brokenDir = workspace();
  const brokenPath = join(brokenDir, 'broken.jsonl');
  const broken = chainOf();
  const brokenChain = new ReceiptChain({
    issuerId: 'issuer-main',
    persistPath: brokenPath,
  });
  await brokenChain.append(requestOf('a'));
  assert.equal(broken.length(), 0);
  writeFileSync(brokenPath, '{"payload":\n', { encoding: 'utf8', flag: 'a' });
  assert.throws(
    () => new ReceiptChain({ issuerId: 'issuer-main', previousPath: brokenPath }),
    /不是合法 JSON/u,
  );

  const missing = new ReceiptChain({
    issuerId: 'issuer-main',
    previousPath: join(dir, 'absent.jsonl'),
    previous: [first],
  });
  assert.equal(missing.length(), 0, 'previousPath 缺文件时不回退到 previous');
});

test('持久化追加：热窗口裁剪 + 导出重放全链', async () => {
  const dir = workspace();
  const path = join(dir, 'chain.jsonl');
  const chain = new ReceiptChain({
    issuerId: 'issuer-main',
    now: () => FIXED_NOW,
    persistPath: path,
    hotWindow: 2,
    retentionDays: 1,
  });
  for (const digest of ['a', 'b', 'c']) {
    await chain.append(requestOf(digest));
  }
  assert.equal(chain.length(), 3);
  assert.equal(chain.cachedCount(), 2, '内存只保留最近 2 条');
  const exported = chain.export();
  assert.deepEqual(
    exported.map((receipt) => receipt.payload.seq),
    [1, 2, 3],
  );
  assert.equal(exported.at(-1)?.payload.action.kind, 'tool_call');

  const nonPersist = chainOf();
  await nonPersist.append(requestOf('x'));
  assert.equal(nonPersist.cachedCount(), 1, '非持久化模式保留全部');
});

test('持久化：热窗口非法值回落默认（0 与 Infinity）', async () => {
  const dir = workspace();
  for (const hotWindow of [0, Number.POSITIVE_INFINITY]) {
    const chain = new ReceiptChain({
      issuerId: 'issuer-main',
      persistPath: join(dir, `chain-${String(hotWindow)}.jsonl`),
      hotWindow,
    });
    assert.equal(chain.cachedCount(), 0);
    await chain.append(requestOf('a'));
    assert.equal(chain.cachedCount(), 1);
  }
});

test('持久化：跨实例对齐 —— 另一进程已追加的回执先接进内存链尾', async () => {
  const dir = workspace();
  const path = join(dir, 'shared.jsonl');
  const writer = new ReceiptChain({ issuerId: 'issuer-main', now: () => FIXED_NOW, persistPath: path });
  await writer.append(requestOf('a'));

  const reader = new ReceiptChain({ issuerId: 'issuer-main', now: () => FIXED_NOW, persistPath: path });
  assert.equal(reader.length(), 0, 'persistPath 只负责写；接管既有链要 previousPath');
  await writer.append(requestOf('b'));
  const third = await reader.append(requestOf('c'));
  assert.equal(third.payload.seq, 3, '先接管他进程 seq=1/2 再追加');
  assert.equal(reader.length(), 3);

  const exported = writer.export();
  assert.deepEqual(
    exported.map((receipt) => receipt.payload.seq),
    [1, 2, 3],
    '短内存记账方导出前必须先与存档对齐',
  );
});

test('持久化：存档比内存短 ⇒ 拒绝续写；坏行 ⇒ 解析即抛', async () => {
  const dir = workspace();
  const path = join(dir, 'truncated.jsonl');
  const chain = new ReceiptChain({ issuerId: 'issuer-main', now: () => FIXED_NOW, persistPath: path });
  await chain.append(requestOf('a'));
  await chain.append(requestOf('b'));
  const lines = readFileSync(path, 'utf8').split(/\r?\n/u).filter((line) => line !== '');
  writeFileSync(path, `${lines[0] ?? ''}\n`, 'utf8');
  await assert.rejects(chain.append(requestOf('c')), /少于内存记账/u);

  const brokenPath = join(dir, 'broken.jsonl');
  const broken = new ReceiptChain({
    issuerId: 'issuer-main',
    now: () => FIXED_NOW,
    persistPath: brokenPath,
  });
  await broken.append(requestOf('a'));
  appendFileSync(brokenPath, 'not-json\n', 'utf8');
  await assert.rejects(broken.append(requestOf('b')), /Unexpected|JSON/u);
});

test('持久化导出：tombstone 跳过；空链导出空数组', async () => {
  const dir = workspace();
  const path = join(dir, 'tombstone.jsonl');
  const chain = new ReceiptChain({ issuerId: 'issuer-main', now: () => FIXED_NOW, persistPath: path });
  assert.deepEqual(chain.export(), []);
  await chain.append(requestOf('a'));
  const tombstone = JSON.stringify({ kind: DurableJsonlAppender.TOMBSTONE_KIND, at: 'x', bytes: 1 });
  appendFileSync(path, `${tombstone}\n`, 'utf8');
  assert.equal(chain.export().length, 1, 'tombstone 不是业务回执，不参与条数校验');
});

test('持久化导出：链尾内容被改写 ⇒ 拒绝导出', async () => {
  const dir = workspace();
  const path = join(dir, 'tampered.jsonl');
  const chain = new ReceiptChain({ issuerId: 'issuer-main', now: () => FIXED_NOW, persistPath: path });
  await chain.append(requestOf('a'));
  const lines = readFileSync(path, 'utf8').split(/\r?\n/u).filter((line) => line !== '');
  const parsed = JSON.parse(lines[0] ?? '') as ActionReceipt;
  const tampered: ActionReceipt = {
    ...parsed,
    payload: { ...parsed.payload, action: { ...parsed.payload.action, argsDigest: 'tampered' } as never },
  };
  writeFileSync(path, `${JSON.stringify(tampered)}\n`, 'utf8');
  assert.throws(() => chain.export(), /链尾哈希与内存链尾不一致|链尾与内存记账不符|链结构不符/u);
});

test('signSummary：未注入 signer 即拒；注入后产出 v2 摘要签名', async () => {
  const unsigned = chainOf();
  await unsigned.append(requestOf('a'));
  await assert.rejects(unsigned.signSummary(), /需要注入 signer/u);

  const signed = new ReceiptChain({
    issuerId: 'issuer-main',
    now: () => FIXED_NOW,
    signer: signerOf('kid-summary'),
  });
  await signed.append(requestOf('a'));
  const committed = await signed.signSummary();
  assert.equal(committed.summary.receiptCount, 1);
  assert.equal(committed.signature.version, 2);
  assert.equal(committed.signature.kid, 'kid-summary');
  assert.ok(committed.signature.value.length > 0);
});

test('导出（非持久化）返回链序快照，不受后续追加影响', async () => {
  const chain = chainOf();
  await chain.append(requestOf('a'));
  const snapshot = chain.export();
  await chain.append(requestOf('b'));
  assert.equal(snapshot.length, 1);
  assert.equal(chain.export().length, 2);
  assert.notEqual(snapshot, chain.export(), '导出必须是新数组');
});

test('R4/p04-5：已复核前缀签名四维全等才走快路径（count/size/mtime/ctime）', () => {
  const signature = new ReceiptPrefixSignature(3, 120, 1000, 2000);
  const same = { count: 3, size: 120, mtimeMs: 1000, ctimeMs: 2000 };
  assert.equal(signature.matches(same), true);

  // 等长改写：size 相同，但 mtime 或 ctime 变了 ⇒ 必须退回全量复核。
  assert.equal(signature.matches({ ...same, mtimeMs: 1001 }), false);
  assert.equal(signature.matches({ ...same, ctimeMs: 2001 }), false, 'ctime 挡住「回拨 mtime」的伪装');
  assert.equal(signature.matches({ ...same, count: 4 }), false);
  assert.equal(signature.matches({ ...same, size: 121 }), false);
});

test('R4/p04-5：连续追加（追加后推进前缀 ⇒ 快路径命中）仍保持线性链与正确导出', async () => {
  const dir = workspace();
  const path = join(dir, 'append-fast-path.jsonl');
  const chain = new ReceiptChain({ issuerId: 'issuer-main', now: () => FIXED_NOW, persistPath: path });
  for (let index = 0; index < 12; index += 1) {
    await chain.append(requestOf(`digest-${String(index)}`));
  }
  assert.equal(chain.length(), 12);

  // 链仍逐条相接（快路径只跳过复核，不改变链语义）。
  const exported = chain.export();
  assert.equal(exported.length, 12);
  let prev = '0'.repeat(64);
  for (const [index, receipt] of exported.entries()) {
    assert.equal(receipt.payload.seq, index + 1);
    assert.equal(receipt.payload.previousReceiptHash, prev);
    prev = ReceiptChain.hashOf(receipt.payload);
  }

  // 另一进程追加（文件字节数变）⇒ 快路径失效、新回执被接管，链继续线性。
  const other = new ReceiptChain({ issuerId: 'issuer-main', now: () => FIXED_NOW, persistPath: path });
  await other.append(requestOf('foreign'));
  const adopted = await chain.append(requestOf('after-foreign'));
  assert.equal(adopted.payload.seq, 14);
  assert.equal(chain.length(), 14);
});
