import { describe, expect, it } from 'vitest';

import { DerElement } from '../../../../src/kernel/receipts/anchors/derElement.ts';
import { Rfc3161Anchor } from '../../../../src/kernel/receipts/anchors/rfc3161Anchor.ts';
import { Rfc3161TokenParser } from '../../../../src/kernel/receipts/anchors/rfc3161TokenParser.ts';
import { Rfc3161TrustResolver } from '../../../../src/kernel/receipts/anchors/rfc3161TrustResolver.ts';
import { TestDer } from '../../../unit/rfc3161Fixture.ts';
import { TestX509 } from '../../../unit/rfc3161CertificateFixture.ts';

/** 断言回调抛错且信息匹配。 */
const expectThrow = (run: () => unknown, pattern: RegExp): void => {
  let message: string | undefined;
  try {
    run();
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  expect(message).toBeDefined();
  expect(message).toMatch(pattern);
};

describe('attestkern-300d DER 读取器边界', () => {
  it('截断输入缺少标签字节时 fail-closed', () => {
    expectThrow(() => DerElement.parseSingle(Buffer.alloc(0)), /截断：缺少标签字节/u);
  });

  it('INTEGER 只接受原始 0x02 标签', () => {
    expectThrow(() => DerElement.parseSingle(TestDer.tlv(0x22, Buffer.alloc(0))).integer(), /期望 INTEGER/u);
    expectThrow(() => DerElement.parseSingle(TestDer.octetString(Buffer.alloc(0))).integer(), /期望 INTEGER/u);
    expectThrow(() => DerElement.parseSingle(TestDer.tlv(0x02, Buffer.alloc(0))).integer(), /内容为空/u);
    expect(DerElement.parseSingle(TestDer.integer(300)).integer()).toBe(300);
  });

  it('OID 弧值按 <40 / <80 / >=80 三档解释首弧', () => {
    expect(DerElement.parseSingle(TestDer.tlv(0x06, Buffer.from([0x27]))).oid()).toBe('0.39');
    expect(DerElement.parseSingle(TestDer.tlv(0x06, Buffer.from([0x4f]))).oid()).toBe('1.39');
    expect(DerElement.parseSingle(TestDer.tlv(0x06, Buffer.from([0x50]))).oid()).toBe('2.0');
  });

  it('OID 只接受原始 0x06 标签且拒绝续位截断', () => {
    expectThrow(() => DerElement.parseSingle(TestDer.integer(1)).oid(), /期望 OBJECT IDENTIFIER/u);
    expectThrow(() => DerElement.parseSingle(TestDer.tlv(0x06, Buffer.from([0x81]))).oid(), /OID 截断/u);
    expect(DerElement.parseSingle(TestDer.oid('1.2.840.113549.1.7.2')).oid()).toBe('1.2.840.113549.1.7.2');
  });

  it('OCTET STRING 拒绝错型标签', () => {
    expectThrow(() => DerElement.parseSingle(TestDer.integer(1)).octetString(), /期望 OCTET STRING/u);
    expect(DerElement.parseSingle(TestDer.octetString(Buffer.from([1, 2]))).octetString()).toEqual(
      Buffer.from([1, 2]),
    );
  });

  it('UTCTime 世纪按 >=50 归 19xx，其余归 20xx', () => {
    const old = DerElement.parseSingle(TestDer.tlv(0x17, Buffer.from('990101000000Z', 'ascii'))).time();
    const modern = DerElement.parseSingle(TestDer.tlv(0x17, Buffer.from('260101000000Z', 'ascii'))).time();
    expect(old).toBe('19990101000000Z');
    expect(modern).toBe('20260101000000Z');
  });

  it('TIME 拒绝非 0x17/0x18 标签与畸形 UTCTime', () => {
    expectThrow(() => DerElement.parseSingle(TestDer.octetString(Buffer.alloc(0))).time(), /期望 UTCTime/u);
    expectThrow(
      () => DerElement.parseSingle(TestDer.tlv(0x17, Buffer.from('26010100Z', 'ascii'))).time(),
      /不是 RFC 5280/u,
    );
  });

  it('GeneralizedTime 拒绝非 0x18 标签与越界日期/时刻', () => {
    expectThrow(
      () => DerElement.parseSingle(TestDer.tlv(0x17, Buffer.from('260101000000Z', 'ascii'))).generalizedTime(),
      /期望 GeneralizedTime/u,
    );
    expectThrow(
      () => DerElement.parseSingle(TestDer.generalizedTime('20261301000000Z')).generalizedTime(),
      /日期越界/u,
    );
    expectThrow(
      () => DerElement.parseSingle(TestDer.generalizedTime('20260101240000Z')).generalizedTime(),
      /时间越界/u,
    );
    expect(DerElement.parseSingle(TestDer.generalizedTime('20261108120000Z')).generalizedTime()).toBe(
      '20261108120000Z',
    );
  });
});

describe('attestkern-300d 令牌解码与信任材料', () => {
  it('规范 base64 解码非空字节', () => {
    expect(Rfc3161TokenParser.decodeToken('AA==')).toEqual(Buffer.from([0]));
  });

  it('SPKI 信任输入解析出公钥与冒号指纹', () => {
    const keys = TestX509.keys();
    const pem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const material = Rfc3161TrustResolver.resolveTrust({ kind: 'spki', publicKeyPem: pem });
    expect(material.fingerprint).toMatch(/^[0-9A-F]{2}(:[0-9A-F]{2})+$/u);
    expect(material.key.asymmetricKeyType).toBe('rsa');
  });

  it('证书信任输入解析出证书公钥', () => {
    const certificate = TestX509.selfSigned({ commonName: 'TSA' });
    const material = Rfc3161TrustResolver.resolveTrust({
      kind: 'certificate',
      certificatePem: certificate.pem,
    });
    expect(material.key.asymmetricKeyType).toBe('rsa');
  });

  it('空 SPKI / 空证书 / 未知 kind 一律抛可读错误', () => {
    expectThrow(
      () => Rfc3161TrustResolver.resolveTrust({ kind: 'spki', publicKeyPem: '  ' }),
      /SPKI 信任输入为空/u,
    );
    expectThrow(
      () => Rfc3161TrustResolver.resolveTrust({ kind: 'certificate', certificatePem: '' }),
      /证书信任输入为空/u,
    );
    expectThrow(
      () =>
        Rfc3161TrustResolver.resolveTrust({
          kind: 'unknown',
        } as unknown as Parameters<typeof Rfc3161TrustResolver.resolveTrust>[0]),
      /未知的 TSA 信任输入类型/u,
    );
  });
});

describe('attestkern-300d TSA 锚定器缺省 fetch 缝', () => {
  it('未注入 fetchImpl 时回落到全局 fetch，且未配置端点直接返回空锚', async () => {
    const anchor = new Rfc3161Anchor({ tsaUrl: '' });
    await expect(anchor.anchor('00')).resolves.toEqual([]);
  });
});
