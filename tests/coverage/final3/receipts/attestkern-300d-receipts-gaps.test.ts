import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { AuditTimelineHtml } from '../../../../src/kernel/receipts/auditTimelineHtml.ts';
import { EnvelopeSignature } from '../../../../src/kernel/receipts/envelopeSignature.ts';
import { EventMerkle } from '../../../../src/kernel/receipts/eventMerkle.ts';
import { ExecutionCertificates } from '../../../../src/kernel/receipts/executionCertificate/executionCertificates.ts';
import { ExecutionGraphs } from '../../../../src/kernel/receipts/executionGraph/executionGraphs.ts';
import { Jcs } from '../../../../src/kernel/receipts/jcs.ts';
import { ReceiptPolicy } from '../../../../src/kernel/receipts/receiptPolicy.ts';
import { SelectiveReceiptProofs } from '../../../../src/kernel/receipts/selectiveReceiptProofs.ts';
import type { AuditPack } from '../../../../src/contracts/ports/receipts/auditPack.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';

const eventOf = (
  sessionId: string,
  seq: number,
  payload: Record<string, unknown> = {},
  type: SessionEvent['type'] = 'system',
): SessionEvent => ({
  id: `${sessionId}-e${String(seq)}`,
  type,
  sessionId,
  timestamp: '2026-11-08T12:00:00.000Z',
  seq,
  payload,
});

const withoutSeq = (event: SessionEvent): SessionEvent => {
  const { seq: _seq, ...rest } = event as SessionEvent & { readonly seq?: number };
  return rest as unknown as SessionEvent;
};

describe('attestkern-300d 事件 Merkle 边界', () => {
  it('事件无 seq 时同样可规范化求叶哈希', () => {
    const withSeq = EventMerkle.leafHash(eventOf('s', 1));
    const noSeq = EventMerkle.leafHash(withoutSeq(eventOf('s', 1)));
    expect(noSeq).toMatch(/^[0-9a-f]{64}$/u);
    expect(noSeq).not.toBe(withSeq);
  });

  it('空事件流的根是固定 EMPTY_ROOT', () => {
    expect(EventMerkle.rootOf([])).toBe(EventMerkle.EMPTY_ROOT);
    expect(EventMerkle.build([]).root).toBe(EventMerkle.EMPTY_ROOT);
  });

  it('包含证明的兄弟节点非法时判伪造', () => {
    const leaf = EventMerkle.leafHash(eventOf('s', 1));
    const root = EventMerkle.rootOf([leaf, EventMerkle.leafHash(eventOf('s', 2))]);
    expect(
      EventMerkle.verifyInclusion(leaf, { index: 0, eventCount: 2, siblings: ['not-hex'], root }),
    ).toBe(false);
    expect(EventMerkle.verifyInclusion(leaf, { index: 0, eventCount: 2, siblings: [], root })).toBe(false);
  });
});

describe('attestkern-300d JCS 边界', () => {
  it('嵌套超过上限时拒绝序列化', () => {
    let nested: unknown = 1;
    for (let index = 0; index < 70; index += 1) nested = { next: nested };
    expect(() => Jcs.serialize(nested)).toThrow(/嵌套超过/u);
  });

  it('非纯 JSON 对象原型（Date / 类实例）拒绝序列化', () => {
    expect(() => Jcs.serialize({ at: new Date() })).toThrow(/不是纯 JSON 对象/u);
    class Holder {
      public readonly value = 1;
    }
    expect(() => Jcs.serialize(new Holder())).toThrow(/Holder/u);
  });
});

describe('attestkern-300d 审计时间线渲染边界', () => {
  const bundle = {
    exportedAt: '2026-11-08T12:00:00.000Z',
    sessions: [
      {
        sessionId: 's1',
        events: [
          eventOf('s1', 1, { name: 123, target: null }, 'tool_call'),
          eventOf('s1', 2, { text: 42 }, 'user'),
          eventOf('s1', 3, { anything: true }, 'system'),
        ],
      },
    ],
  };

  it('包与会话缺回执字段时仍可渲染（回执条数按 0）', () => {
    const html = AuditTimelineHtml.generate({
      bundle,
      signature: { version: 2, alg: 'EdDSA', kid: 'k1', value: 'x' },
    } as unknown as Parameters<typeof AuditTimelineHtml.generate>[0]);
    expect(html).toContain('回执条数=0');
    expect(html).toContain('会话 s1');
  });

  it('tool_call 的非字符串 name 与 user 的非字符串 text 退化为 JSON 摘要', () => {
    const html = AuditTimelineHtml.generate({
      bundle,
      signature: { version: 2, alg: 'EdDSA', kid: 'k1', value: 'x' },
    } as unknown as Parameters<typeof AuditTimelineHtml.generate>[0]);
    expect(html).toContain('&quot;anything&quot;');
    expect(html).toContain('&quot;text&quot;');
  });
});

describe('attestkern-300d 信封签名信任根形态', () => {
  const keys = generateKeyPairSync('ed25519');
  const signer = {
    alg: 'EdDSA' as const,
    kid: 'ed-1',
    sign: async (bytes: Buffer): Promise<Buffer> => cryptoSign(null, bytes, keys.privateKey),
  };

  it('信任根给 PEM 字符串时按字符串分支验签', async () => {
    const value = { hello: 'world' };
    const signature = await EnvelopeSignature.sign(value, signer);
    const pem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    expect(EnvelopeSignature.verify(value, signature, { 'ed-1': pem }).ok).toBe(true);
  });

  it('信任根给 DER Buffer 时同样可验', async () => {
    const value = { hello: 'buffer' };
    const signature = await EnvelopeSignature.sign(value, signer);
    const der = keys.publicKey.export({ type: 'spki', format: 'der' });
    expect(EnvelopeSignature.verify(value, signature, { 'ed-1': der }).ok).toBe(true);
  });
});

describe('attestkern-300d 选择性回执包含证明边界', () => {
  const receipt = {
    payload: { issuerId: 'i1', seq: 1, sessionId: 's1' },
  } as unknown as Parameters<typeof SelectiveReceiptProofs.leafHash>[0];

  it('绑定缺失或 merkleRoot 形态非法时判无效', () => {
    expect(SelectiveReceiptProofs.verify(undefined, 's1', [])).toBe(false);
    expect(
      SelectiveReceiptProofs.verify(
        { issuerId: 'i1', receiptCount: 1, tailHash: 'x' } as unknown as Parameters<
          typeof SelectiveReceiptProofs.verify
        >[0],
        's1',
        [],
      ),
    ).toBe(false);
    expect(
      SelectiveReceiptProofs.verify(
        { issuerId: 'i1', receiptCount: 1, tailHash: 'x', merkleRoot: 'zz' } as unknown as Parameters<
          typeof SelectiveReceiptProofs.verify
        >[0],
        's1',
        [],
      ),
    ).toBe(false);
  });

  it('不可信 disclosures 抛错时按无效处理（不向上抛）', () => {
    const hostile = [
      {
        get receipt(): never {
          throw new Error('boom');
        },
        proof: {},
      },
    ];
    expect(
      SelectiveReceiptProofs.verify(
        { issuerId: 'i1', receiptCount: 1, tailHash: 'x', merkleRoot: 'a'.repeat(64) } as unknown as Parameters<
          typeof SelectiveReceiptProofs.verify
        >[0],
        's1',
        hostile as unknown as Parameters<typeof SelectiveReceiptProofs.verify>[2],
      ),
    ).toBe(false);
  });

  it('合法证明可复核通过', () => {
    const receipts = [receipt];
    const disclosures = SelectiveReceiptProofs.build(receipts, 's1');
    const binding = {
      issuerId: 'i1',
      receiptCount: 1,
      tailHash: 'x',
      merkleRoot: SelectiveReceiptProofs.root(receipts),
    };
    expect(
      SelectiveReceiptProofs.verify(
        binding as unknown as Parameters<typeof SelectiveReceiptProofs.verify>[0],
        's1',
        disclosures,
      ),
    ).toBe(true);
  });
});

describe('attestkern-300d 回执策略边界', () => {
  const basePack = {
    version: 1,
    exportedAt: '2026-11-08T12:00:00.000Z',
    sessions: [],
    receipts: [],
    anchors: [],
    chain: [],
  } as unknown as AuditPack;

  it('receipts 非数组 / seq 非数字 / anchors 非数组时按缺省处理', () => {
    const pack = {
      ...basePack,
      receipts: [{ payload: { seq: 'x', anchors: 'nope' }, anchors: 'nope' }],
    } as unknown as AuditPack;
    const verdict = ReceiptPolicy.verify(
      pack,
      undefined,
      undefined,
      { witnessQuorum: { threshold: 1, trusts: [] } },
    );
    expect(verdict.problems.some((problem) => problem.code === 'WITNESS_QUORUM_NOT_MET')).toBe(true);
  });

  it('期望对手方绑定时缺失 envelopeHash 记 COUNTERPARTY_MISMATCH', () => {
    const pack = {
      ...basePack,
      receipts: [{ payload: { seq: 1 }, anchors: [] }],
    } as unknown as AuditPack;
    const verdict = ReceiptPolicy.verify(pack, undefined, undefined, {
      expectedCounterpartyEnvelopeHash: 'deadbeef',
    });
    expect(verdict.problems.some((problem) => problem.code === 'COUNTERPARTY_MISMATCH')).toBe(true);
    expect(verdict.compliant).toBe(false);
  });
});

describe('attestkern-300d 执行证书 / 执行图边界', () => {
  const parentEvent = eventOf('p', 1, { note: 'no child mention' });

  it('工具面描述缺省按空串摘要', () => {
    const withDescription = ExecutionCertificates.digestOf([
      { name: 'read', description: '读取', parameters: { type: 'object' } },
    ] as unknown as Parameters<typeof ExecutionCertificates.digestOf>[0]);
    const withoutDescription = ExecutionCertificates.digestOf([
      { name: 'read', parameters: { type: 'object' } },
    ] as unknown as Parameters<typeof ExecutionCertificates.digestOf>[0]);
    expect(withDescription).toMatch(/^[0-9a-f]{64}$/u);
    expect(withoutDescription).not.toBe(withDescription);
  });

  it('期望绑定带 merkleRoot 而证书未给时判绑定不一致', () => {
    const certificate = ExecutionCertificates.build({
      events: [parentEvent],
      receipt: { issuerId: 'i1', receiptCount: 1, tailHash: 'a'.repeat(64) },
    });
    const verdict = ExecutionCertificates.verify([parentEvent], certificate, {
      receipt: {
        issuerId: 'i1',
        receiptCount: 1,
        tailHash: 'a'.repeat(64),
        merkleRoot: 'b'.repeat(64),
      },
    });
    expect(verdict.problems.some((problem) => problem.code === 'RECEIPT_BINDING_MISMATCH')).toBe(true);
  });

  it('信任根给非法 PEM 串时验签异常归一为 SIGNATURE_INVALID', async () => {
    const keys = generateKeyPairSync('ed25519');
    const signer = {
      alg: 'EdDSA' as const,
      kid: 'bad',
      sign: async (bytes: Buffer): Promise<Buffer> => cryptoSign(null, bytes, keys.privateKey),
    };
    const certificate = ExecutionCertificates.build({ events: [parentEvent] });
    const signed = await ExecutionCertificates.sign(certificate, signer);
    const verdict = ExecutionCertificates.verify([parentEvent], signed, {
      trustStore: { bad: 'not-a-public-key' },
    });
    expect(verdict.problems.some((problem) => problem.code === 'SIGNATURE_INVALID')).toBe(true);
  });

  it('图构造缺省 sessionId / receipt / issuedAt 时可用；委派事件未提子会话时判 DELEGATION_MISMATCH', () => {
    const kidEvent = eventOf('kid', 1, { note: 'plain' });
    const parentCertificate = ExecutionCertificates.build({ events: [parentEvent] });
    const childCertificate = ExecutionCertificates.build({ events: [kidEvent], issuedAt: '2026-11-08T00:00:00.000Z' });
    const graph = ExecutionGraphs.build({
      runs: [{ events: [parentEvent] }, { events: [kidEvent], sessionId: 'kid' }],
      edges: [
        {
          parentSessionId: 'p',
          childSessionId: 'kid',
          delegationEventHash: EventMerkle.leafHash(parentEvent),
        },
      ],
    });
    expect(graph.nodes.map((node) => node.sessionId)).toEqual(['p', 'kid']);
    expect(graph.issuedAt).toBeTypeOf('string');
    expect(childCertificate.sessionId).toBe('kid');
    expect(parentCertificate.sessionId).toBe('p');

    const verdict = ExecutionGraphs.verify(graph, [{ events: [parentEvent] }, { events: [kidEvent] }]);
    expect(verdict.problems.some((problem) => problem.code === 'DELEGATION_MISMATCH')).toBe(true);
  });

  it('父会话事件流缺失时委派哈希按空流处理', () => {
    const kidEvent = eventOf('kid', 1, { note: 'plain' });
    const graph = ExecutionGraphs.build({
      runs: [{ events: [parentEvent] }, { events: [kidEvent] }],
      edges: [
        {
          parentSessionId: 'p',
          childSessionId: 'kid',
          delegationEventHash: EventMerkle.leafHash(parentEvent),
        },
      ],
      issuedAt: '2026-11-08T00:00:00.000Z',
    });
    const verdict = ExecutionGraphs.verify(graph, [{ events: [kidEvent] }]);
    expect(verdict.problems.some((problem) => problem.code === 'DELEGATION_MISMATCH')).toBe(true);
  });
});
