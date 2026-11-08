/**
 * 契约测试：审计包复核的篡改检测（m5-tamper-detect）+ 诚实签名语义 + 复核零出网。
 *
 * 变异判据四连（PLAN §6.3）：四类篡改**必须**被检出——去掉复核逻辑任一条，
 * 对应断言变红（自证）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { test } from 'vitest';

import { AuditPacks, JoseReceiptSigner, ReceiptChain } from '../../src/index.ts';
import { Jcs } from '../../src/receipts.ts';
import type { ActionReceipt, AuditPack } from '../../src/index.ts';

const action = (n: number) => ({
  kind: 'tool_call' as const,
  toolName: 'probe',
  argsDigest: `d-${String(n)}`,
  ok: true,
});

const signedPack = async (count = 4): Promise<AuditPack> => {
  const signer = await JoseReceiptSigner.create({ kid: 'k1' });
  const chain = new ReceiptChain({ issuerId: 'issuer-T', signer });
  for (let i = 0; i < count; i++) await chain.append({ sessionId: 's', action: action(i) });
  return { issuerId: 'issuer-T', exportedAt: '2026-11-04T00:00:00Z', receipts: chain.export() };
}

/** 手造 n 条链（无签发器依赖，专供删头/重排变异）。 */
const makeChain = (labels: readonly string[]): ActionReceipt[] => {
  let prev = '0'.repeat(64);
  return labels.map((label, i) => {
    const payload = {
      receiptId: `id-${label}`,
      issuerId: 'issuer-T',
      sessionId: 's',
      seq: i + 1,
      timestamp: `2026-11-04T00:00:0${String(i)}Z`,
      previousReceiptHash: prev,
      action: { kind: 'tool_call', toolName: 'probe', argsDigest: label, ok: true } as const,
    };
    prev = createHash('sha256').update(Buffer.from(Jcs.serialize(payload), 'utf8')).digest('hex');
    return { payload, signature: null, anchors: [] };
  });
}

test('m5-tamper-detect ①：改 payload 字段 ⇒ 后继 CHAIN_BREAK（payload 变了哈希没跟上）', async () => {
  const pack = await signedPack();
  const tampered: AuditPack = {
    ...pack,
    receipts: pack.receipts.map((receipt, i) =>
      i === 1
        ? {
            ...receipt,
            payload: {
              ...receipt.payload,
              action: { kind: 'tool_call', toolName: 'probe', argsDigest: 'FORGED', ok: true },
            },
          }
        : receipt,
    ),
  };
  const verdict = AuditPacks.verify(tampered);
  assert.equal(verdict.ok, false, 'payload 篡改必须被抓');
  assert.ok(verdict.problems.some((p) => p.code === 'CHAIN_BREAK'), JSON.stringify(verdict.problems));
});

test('m5-tamper-detect ②：删首条 ⇒ SEQ_GAP + CHAIN_BREAK（防删头攻击）', () => {
  const missingFirst: AuditPack = {
    issuerId: 'issuer-T',
    exportedAt: 'x',
    receipts: makeChain(['a', 'b', 'c']).slice(1),
  };
  const verdict = AuditPacks.verify(missingFirst);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((p) => p.code === 'CHAIN_BREAK'), '首条 previous ≠ 创世必须红');
  assert.ok(verdict.problems.some((p) => p.code === 'SEQ_GAP'), 'seq 从 2 开始必须红');
});

test('m5-tamper-detect ③：换锚点（伪造令牌不可解析）⇒ ANCHOR_MALFORMED + 不合规', async () => {
  const pack = await signedPack();
  const tampered: AuditPack = {
    ...pack,
    receipts: pack.receipts.map((receipt, i) =>
      i === 0
        ? {
            ...receipt,
            anchors: [
              {
                kind: 'rfc3161' as const,
                anchoredAt: '2026-11-04T00:00:00Z',
                token: Buffer.from('forged token without any digest').toString('base64'),
              },
            ],
          }
        : receipt,
    ),
  };
  const verdict = AuditPacks.verify(tampered);
  // 分层语义：换锚不破坏链结构（ok=true），但它是**合规档问题**——problems 必须点名、
  // compliant 必须为 false（缺锚/错锚的包是真包，但不合规）。
  // 2026-11-08 真实验签器落地后：伪造令牌不是合法 TimeStampResp ⇒ 具体码是 ANCHOR_MALFORMED
  // （旧实现只做字节包含，会误报 ANCHOR_MISMATCH）。
  assert.ok(
    verdict.problems.some((p) => p.code === 'ANCHOR_MALFORMED'),
    '换锚必须被复核器点名：' + JSON.stringify(verdict.problems),
  );
  assert.equal(verdict.compliant, false, '换锚绝不能判合规');
});

test('m5-tamper-detect ④：重排两条 ⇒ SEQ_GAP（顺序即事实）', async () => {
  const pack = await signedPack();
  const reordered: AuditPack = {
    ...pack,
    receipts: [pack.receipts[1]!, pack.receipts[0]!, ...pack.receipts.slice(2)],
  };
  const verdict = AuditPacks.verify(reordered);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((p) => p.code === 'SEQ_GAP'), JSON.stringify(verdict.problems.slice(0, 3)));
});

test('诚实签名语义：无信任根 ⇒ signatureChecked:false + UNPROVEN_ORIGIN（不静默）', async () => {
  const pack = await signedPack();
  const noTrust = AuditPacks.verify(pack);
  assert.equal(noTrust.signatureChecked, false, '没查绝不说成查过');
  assert.ok(noTrust.problems.some((p) => p.code === 'UNPROVEN_ORIGIN'));
});

test('有信任根 + 伪造锚定形态 ⇒ 全链验签通过，但令牌不可解析 ⇒ 不判锚定/合规（2026-11-08 之后）', async () => {
  // 签发器现场生成密钥并导出公钥（kid→SPKI 作信任根），链挂伪造 TSA 锚
  // （令牌字节里确实包含载荷哈希——旧实现会把它当「形态匹配」）。
  const signer = await JoseReceiptSigner.create({ kid: 'k-fix' });
  const spki = signer.publicSpki();
  const chain = new ReceiptChain({ issuerId: 'issuer-K', signer });
  for (let i = 0; i < 3; i++) await chain.append({ sessionId: 's', action: action(i) });
  const receipts = chain.export().map((receipt) => ({
    ...receipt,
    anchors: [
      {
        kind: 'rfc3161' as const,
        anchoredAt: '2026-11-04T00:00:00Z',
        token: Buffer.concat([
          Buffer.from('fake-tsa-response|'),
          Buffer.from(ReceiptChain.hashOf(receipt.payload), 'hex'),
        ]).toString('base64'),
      },
    ],
  }));
  const verdict = AuditPacks.verify(
    { issuerId: 'issuer-K', exportedAt: 'x', receipts },
    { 'k-fix': spki },
  );
  assert.equal(verdict.signatureChecked, true, '给了信任根就必须真的查');
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
  // 真实验签器落地后：令牌字节包含哈希已不再被读成 imprint 匹配——
  // 非 DER 令牌 ⇒ anchorTokenContainsDigest=false、anchorStatus='malformed'、
  // anchored/compliant 一律 false，并显式报 ANCHOR_MALFORMED。
  // 伪造 `token=base64(digest)` 不再能冒充合规。
  assert.equal(verdict.compliant, false, '仅令牌包含哈希绝不判合规');
  assert.equal(verdict.verdicts[0]?.anchorTokenContainsDigest, false);
  assert.equal(verdict.verdicts[0]?.anchorStatus, 'malformed');
  assert.equal(verdict.verdicts[0]?.anchored, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'ANCHOR_MALFORMED'));
});

test('m5-no-network-in-verify：复核器与独立 CLI 的 import 白名单（零出网）', () => {
  const verifier = readFileSync('src/kernel/receipts/auditPack.ts', 'utf8');
  assert.ok(
    !/from\s+['"][^'"]*(http|https|net|tls|dns)/.test(verifier),
    '复核器不得 import 网络设施',
  );
  const cli = readFileSync('scripts/verifyReceipts.mjs', 'utf8').replace(/^\s*\*.*$/gm, '');
  assert.ok(!/\bfetch\b/.test(cli), '独立复核 CLI 代码不得出现 fetch（注释里的禁令说明不算）');
  assert.ok(!/import\s[^;]*(http|net|tls)/.test(cli), '独立复核 CLI 零出网');
});

test('畸形包 fail-closed：不可规范化载荷不得抛裸 JcsError（P0 回归）', () => {
  // 形状守卫放行（seq/prev/receiptId 都是合法类型），但额外字段不可规范化：
  //   - `1e999` JSON.parse 得 Infinity；Jcs 明确拒绝 NaN/Infinity。
  // 工作台 `/api/audit/verify` 会直接喂这种外部 JSON ⇒ 复核器必须返回问题码而非 500。
  const poisoned = {
    seq: 1,
    previousReceiptHash: ReceiptChain.GENESIS,
    receiptId: 'r-poison',
    bogus: Number.POSITIVE_INFINITY,
  } as unknown as ActionReceipt['payload'];
  const pack = {
    issuerId: 'issuer-X',
    exportedAt: '2026-11-07T00:00:00Z',
    receipts: [{ payload: poisoned, signature: null, anchors: [] }],
  } as unknown as AuditPack;
  let verdict: ReturnType<typeof AuditPacks.verify> | undefined;
  assert.doesNotThrow(() => {
    verdict = AuditPacks.verify(pack);
  });
  assert.equal(verdict?.ok, false);
  assert.ok(
    verdict?.problems.some((problem) => problem.code === 'NOT_CANONICAL'),
    `应给出 NOT_CANONICAL：${JSON.stringify(verdict?.problems)}`,
  );
});
