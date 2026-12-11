import { sign as cryptoSign } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { Rfc3161CertificateChain } from '../../../../src/kernel/receipts/anchors/rfc3161CertificateChain.ts';
import { Rfc3161Revocation } from '../../../../src/kernel/receipts/anchors/rfc3161Revocation.ts';
import { Rfc3161Verifier } from '../../../../src/kernel/receipts/anchors/rfc3161Verifier.ts';
import { Rfc3161Oids } from '../../../../src/kernel/receipts/anchors/rfc3161Oids.ts';
import { TestDer, TstFixture } from '../../../unit/rfc3161Fixture.ts';
import { TestX509 } from '../../../unit/rfc3161CertificateFixture.ts';
import type { TestCert } from '../../../unit/rfc3161CertificateFixture.ts';

const EKU_TIME_STAMPING = '1.3.6.1.5.5.7.3.8';
const OID_KEY_USAGE = '2.5.29.15';
const OID_BASIC_CONSTRAINTS = '2.5.29.19';
const RSA_SHA256 = Rfc3161Oids.RSA_SHA256;
const GEN_TIME = new Date('2026-11-08T12:00:00.000Z');

/** 构造任意扩展（oid + 可选 critical + OCTET STRING 值）。 */
const extension = (oid: string, value: Buffer, critical = false): Buffer =>
  TestDer.sequence(
    TestDer.oid(oid),
    ...(critical ? [TestDer.tlv(0x01, Buffer.from([0xff]))] : []),
    TestDer.octetString(value),
  );

/** TSA 叶子证书扩展（critical EKU + digitalSignature keyUsage）。 */
const tsaExtensions = (): readonly Buffer[] => [
  TestX509.extensionEku([EKU_TIME_STAMPING], true),
  TestX509.extensionKeyUsage({ digitalSignature: true }, true),
];

/** 自签信任根。 */
const rootOf = (): TestCert =>
  TestX509.selfSigned({ commonName: 'Root', serial: 1, extensions: [TestX509.extensionCa(true)] });

/** 由信任根签发的 TSA 叶子。 */
const leafOf = (root: TestCert, extensions: readonly Buffer[] = tsaExtensions()): TestCert =>
  TestX509.issued({ commonName: 'TSA', serial: 42, extensions }, root);

/** 构造一份可签名 CRL（字段可按需裁剪）。 */
const crlOf = (
  signer: TestCert,
  options: {
    readonly entries?: readonly Buffer[];
    readonly thisUpdate?: string | undefined;
    readonly nextUpdate?: string | undefined;
    readonly version?: boolean | undefined;
    readonly signatureOid?: string | undefined;
    readonly signatureBytes?: Buffer | undefined;
  } = {},
): string => {
  const thisUpdate = options.thisUpdate ?? '20260101000000Z';
  const tbs = TestDer.sequence(
    ...(options.version === true ? [TestDer.context(0, TestDer.integer(1))] : []),
    TestDer.sequence(TestDer.algorithm(RSA_SHA256)),
    TestDer.sequence(),
    ...(thisUpdate === '' ? [] : [TestDer.generalizedTime(thisUpdate)]),
    ...(options.nextUpdate === undefined ? [] : [TestDer.generalizedTime(options.nextUpdate)]),
    ...(options.entries === undefined || options.entries.length === 0
      ? []
      : [TestDer.sequence(...options.entries)]),
  );
  const signature = options.signatureBytes ?? cryptoSign('sha256', tbs, signer.keys.privateKey);
  return TestDer.sequence(
    tbs,
    TestDer.algorithm(options.signatureOid ?? RSA_SHA256),
    TestDer.tlv(0x03, options.signatureBytes === undefined ? Buffer.concat([Buffer.from([0]), signature]) : signature),
  ).toString('base64');
};

/** 构造一份可签名 OCSP BasicResponse（字段可按需裁剪）。 */
const ocspOf = (
  signer: TestCert,
  options: {
    readonly serial?: number | undefined;
    readonly certIdFields?: readonly Buffer[] | undefined;
    readonly status?: Buffer | undefined;
    readonly thisUpdate?: string | undefined;
    readonly producedAt?: string | undefined;
  } = {},
): string => {
  const certId =
    options.certIdFields === undefined
      ? TestDer.sequence(
          TestDer.algorithm(Rfc3161Oids.SHA256),
          TestDer.octetString(Buffer.alloc(32, 1)),
          TestDer.octetString(Buffer.alloc(32, 2)),
          TestDer.integer(options.serial ?? 42),
        )
      : TestDer.sequence(...options.certIdFields);
  const single = TestDer.sequence(
    certId,
    options.status ?? TestDer.context(0, Buffer.alloc(0)),
    TestDer.generalizedTime(options.thisUpdate ?? '20261108120000Z'),
  );
  const tbs = TestDer.sequence(
    TestDer.context(0, TestDer.integer(1)),
    TestDer.sequence(),
    TestDer.generalizedTime(options.producedAt ?? '20261108120000Z'),
    TestDer.sequence(single),
  );
  const signature = cryptoSign('sha256', tbs, signer.keys.privateKey);
  const basic = TestDer.sequence(
    tbs,
    TestDer.algorithm(RSA_SHA256),
    TestDer.tlv(0x03, Buffer.concat([Buffer.from([0]), signature])),
  );
  const responseBytes = TestDer.sequence(
    TestDer.oid(Rfc3161Oids.OCSP_BASIC),
    TestDer.octetString(basic),
  );
  return TestDer.sequence(
    TestDer.tlv(0x0a, Buffer.from([0])),
    TestDer.context(0, responseBytes),
  ).toString('base64');
};

describe('attestkern-300d TSA 证书链边界', () => {
  const root = rootOf();
  const leaf = leafOf(root);

  it('合规链（叶子 → 固定信任根）通过', () => {
    const verdict = Rfc3161CertificateChain.validate(
      { certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem] },
      GEN_TIME,
      undefined,
    );
    expect(verdict.ok).toBe(true);
    expect(verdict.depth).toBe(2);
    expect(verdict.leafCertificatePem).toBeDefined();
  });

  it('任一 PEM 无法解析时给结构化失败（不抛裸异常）', () => {
    const badLeaf = Rfc3161CertificateChain.validate(
      { certificatePem: 'not-a-certificate', chainPem: [], trustedRoots: [root.pem] },
      GEN_TIME,
      undefined,
    );
    expect(badLeaf.ok).toBe(false);
    expect(badLeaf.detail).toMatch(/证书无法解析/u);
    const badChain = Rfc3161CertificateChain.validate(
      { certificatePem: leaf.pem, chainPem: ['not-a-certificate'], trustedRoots: [root.pem] },
      GEN_TIME,
      undefined,
    );
    expect(badChain.ok).toBe(false);
    const badRoot = Rfc3161CertificateChain.validate(
      { certificatePem: leaf.pem, chainPem: [], trustedRoots: ['not-a-certificate'] },
      GEN_TIME,
      undefined,
    );
    expect(badRoot.ok).toBe(false);
  });

  it('信任根为空 / genTime 不可解析时 fail-closed', () => {
    const noRoots = Rfc3161CertificateChain.validate(
      { certificatePem: leaf.pem, chainPem: [], trustedRoots: [] },
      GEN_TIME,
      undefined,
    );
    expect(noRoots.detail).toMatch(/trustedRoots 为空/u);
    const badTime = Rfc3161CertificateChain.validate(
      { certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem] },
      new Date(Number.NaN),
      undefined,
    );
    expect(badTime.detail).toMatch(/genTime 无法解析/u);
  });

  it('叶子是 CA / 缺 EKU / EKU 非 critical / 缺 keyUsage 逐项拒绝', () => {
    const caLeaf = leafOf(root, [...tsaExtensions(), TestX509.extensionCa(true)]);
    expect(
      Rfc3161CertificateChain.validate(
        { certificatePem: caLeaf.pem, chainPem: [], trustedRoots: [root.pem] },
        GEN_TIME,
        undefined,
      ).detail,
    ).toMatch(/CA 证书/u);

    const noEku = leafOf(root, [TestX509.extensionKeyUsage({ digitalSignature: true }, true)]);
    expect(
      Rfc3161CertificateChain.validate(
        { certificatePem: noEku.pem, chainPem: [], trustedRoots: [root.pem] },
        GEN_TIME,
        undefined,
      ).detail,
    ).toMatch(/缺少 id-kp-timeStamping/u);

    const nonCriticalEku = leafOf(root, [
      TestX509.extensionEku([EKU_TIME_STAMPING], false),
      TestX509.extensionKeyUsage({ digitalSignature: true }, true),
    ]);
    expect(
      Rfc3161CertificateChain.validate(
        { certificatePem: nonCriticalEku.pem, chainPem: [], trustedRoots: [root.pem] },
        GEN_TIME,
        undefined,
      ).detail,
    ).toMatch(/critical/u);

    const noKeyUsage = leafOf(root, [TestX509.extensionEku([EKU_TIME_STAMPING], true)]);
    expect(
      Rfc3161CertificateChain.validate(
        { certificatePem: noKeyUsage.pem, chainPem: [], trustedRoots: [root.pem] },
        GEN_TIME,
        undefined,
      ).detail,
    ).toMatch(/缺少 keyUsage/u);
  });

  it('keyUsage 扩展形态非法（非 BIT STRING / 内容不足）转成结构化失败', () => {
    const notBitString = leafOf(root, [
      TestX509.extensionEku([EKU_TIME_STAMPING], true),
      extension(OID_KEY_USAGE, TestDer.sequence()),
    ]);
    expect(
      Rfc3161CertificateChain.validate(
        { certificatePem: notBitString.pem, chainPem: [], trustedRoots: [root.pem] },
        GEN_TIME,
        undefined,
      ).detail,
    ).toMatch(/keyUsage 无法解析/u);

    const shortBits = leafOf(root, [
      TestX509.extensionEku([EKU_TIME_STAMPING], true),
      extension(OID_KEY_USAGE, TestDer.tlv(0x03, Buffer.from([0x07]))),
    ]);
    expect(
      Rfc3161CertificateChain.validate(
        { certificatePem: shortBits.pem, chainPem: [], trustedRoots: [root.pem] },
        GEN_TIME,
        undefined,
      ).detail,
    ).toMatch(/keyUsage 无法解析/u);
  });

  it('basicConstraints 空 SEQUENCE 视为非 CA（继续通过扩展判据）', () => {
    const verdict = Rfc3161CertificateChain.validate(
      {
        certificatePem: leafOf(root, [...tsaExtensions(), extension(OID_BASIC_CONSTRAINTS, TestDer.sequence())])
          .pem,
        chainPem: [],
        trustedRoots: [root.pem],
      },
      GEN_TIME,
      undefined,
    );
    expect(verdict.ok).toBe(true);
  });

  it('policy 名单缺省/不匹配时拒绝', () => {
    const mismatch = Rfc3161CertificateChain.validate(
      { certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem], policies: ['1.2.3'] },
      GEN_TIME,
      undefined,
    );
    expect(mismatch.detail).toMatch(/不在允许名单内/u);
    const matched = Rfc3161CertificateChain.validate(
      { certificatePem: leaf.pem, chainPem: [], trustedRoots: [root.pem], policies: ['1.2.3'] },
      GEN_TIME,
      '1.2.3',
    );
    expect(matched.ok).toBe(true);
  });

  it('超过 16 层的链终止于未知根时判超限', () => {
    const unrelated = rootOf();
    let current: TestCert = TestX509.selfSigned({ commonName: 'CA17' });
    const chain: TestCert[] = [];
    for (let index = 16; index >= 1; index -= 1) {
      current = TestX509.issued({ commonName: `CA${String(index)}`, serial: index }, current);
      chain.unshift(current);
    }
    const deepLeaf = TestX509.issued({ commonName: 'DeepTSA', serial: 99, extensions: tsaExtensions() }, chain[0]!);
    const verdict = Rfc3161CertificateChain.validate(
      { certificatePem: deepLeaf.pem, chainPem: chain.map((cert) => cert.pem), trustedRoots: [unrelated.pem] },
      GEN_TIME,
      undefined,
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toMatch(/超过 16 层/u);
  }, 60_000);
});

describe('attestkern-300d 离线吊销证据边界', () => {
  const leaf = TestX509.selfSigned({ commonName: 'TSA', serial: 42 });
  const context = { leafCertificatePem: leaf.pem, issuerCertificatePem: leaf.pem, genTime: GEN_TIME };

  it('CRL 结构字段不足 / 缺 thisUpdate 时如实未检查', () => {
    const shortList = TestDer.sequence(TestDer.sequence(), TestDer.sequence()).toString('base64');
    expect(Rfc3161Revocation.checkCrl(shortList, context).detail).toMatch(/字段不足/u);
    expect(Rfc3161Revocation.checkCrl(crlOf(leaf, { thisUpdate: '' }), context).detail).toMatch(/TIME 字段缺失/u);
  });

  it('CRL 带 version 与 nextUpdate 分片可正常判定', () => {
    const verdict = Rfc3161Revocation.checkCrl(
      crlOf(leaf, { version: true, nextUpdate: '20270101000000Z' }),
      context,
    );
    expect(verdict.checked).toBe(true);
    expect(verdict.revoked).toBe(false);
  });

  it('CRL 吊销条目非 INTEGER 时跳过而不误判', () => {
    const verdict = Rfc3161Revocation.checkCrl(
      crlOf(leaf, { entries: [TestDer.sequence(TestDer.tlv(0x01, Buffer.from([0xff])))] }),
      context,
    );
    expect(verdict.checked).toBe(true);
    expect(verdict.revoked).toBe(false);
  });

  it('CRL 未知签名算法 OID / 非空 BIT STRING 形态错误一律未检查', () => {
    expect(Rfc3161Revocation.checkCrl(crlOf(leaf, { signatureOid: '1.2.3.4.5' }), context).detail).toMatch(
      /签名验证失败/u,
    );
    expect(
      Rfc3161Revocation.checkCrl(crlOf(leaf, { signatureBytes: Buffer.alloc(0) }), context).detail,
    ).toMatch(/非空 BIT STRING/u);
  });

  it('CRL TIME 带毫秒分片时可解析', () => {
    const verdict = Rfc3161Revocation.checkCrl(crlOf(leaf, { thisUpdate: '20260101000000.500Z' }), context);
    expect(verdict.checked).toBe(true);
  });

  it('序列号 0 与空 INTEGER 内容规范化一致（命中吊销）', () => {
    const zeroLeaf = TestX509.selfSigned({ commonName: 'TSA', serial: 0 });
    const verdict = Rfc3161Revocation.checkCrl(
      crlOf(zeroLeaf, { entries: [TestDer.sequence(TestDer.tlv(0x02, Buffer.alloc(0)))] }),
      { leafCertificatePem: zeroLeaf.pem, issuerCertificatePem: zeroLeaf.pem, genTime: GEN_TIME },
    );
    expect(verdict.checked).toBe(true);
    expect(verdict.revoked).toBe(true);
  });

  it('OCSP certID 缺序列号/non-INTEGER/序列号不符时如实未检查', () => {
    const missingSerial = ocspOf(leaf, {
      certIdFields: [
        TestDer.algorithm(Rfc3161Oids.SHA256),
        TestDer.octetString(Buffer.alloc(32, 1)),
        TestDer.octetString(Buffer.alloc(32, 2)),
      ],
    });
    expect(Rfc3161Revocation.checkOcsp(missingSerial, context).detail).toMatch(/未包含序列号/u);

    const nonInteger = ocspOf(leaf, {
      certIdFields: [
        TestDer.algorithm(Rfc3161Oids.SHA256),
        TestDer.octetString(Buffer.alloc(32, 1)),
        TestDer.octetString(Buffer.alloc(32, 2)),
        TestDer.tlv(0x01, Buffer.from([0xff])),
      ],
    });
    expect(Rfc3161Revocation.checkOcsp(nonInteger, context).checked).toBe(false);

    const otherSerial = ocspOf(leaf, { serial: 43 });
    expect(Rfc3161Revocation.checkOcsp(otherSerial, context).detail).toMatch(/未包含序列号/u);
  });

  it('OCSP unknown 状态不得当作未吊销', () => {
    const verdict = Rfc3161Revocation.checkOcsp(ocspOf(leaf, { status: TestDer.context(2, Buffer.alloc(0)) }), context);
    expect(verdict.checked).toBe(false);
    expect(verdict.detail).toMatch(/unknown/u);
  });

  it('OCSP thisUpdate 晚于 genTime / producedAt 晚于 genTime 超 5 分钟如实未检查', () => {
    const notYet = Rfc3161Revocation.checkOcsp(ocspOf(leaf, { thisUpdate: '20270101000000Z' }), context);
    expect(notYet.detail).toMatch(/尚未生效/u);

    const late = Rfc3161Revocation.checkOcsp(ocspOf(leaf, { thisUpdate: '20261108100000Z' }), {
      leafCertificatePem: leaf.pem,
      issuerCertificatePem: leaf.pem,
      genTime: new Date('2026-11-08T10:00:00.000Z'),
    });
    expect(late.detail).toMatch(/producedAt 晚于 genTime/u);
  });

  it('OCSP 签名不是该签发者所签时如实未检查', () => {
    const other = TestX509.selfSigned({ commonName: 'Other', serial: 7 });
    const verdict = Rfc3161Revocation.checkOcsp(ocspOf(leaf, { serial: 42 }), {
      leafCertificatePem: leaf.pem,
      issuerCertificatePem: other.pem,
      genTime: GEN_TIME,
    });
    expect(verdict.checked).toBe(false);
    expect(verdict.detail).toMatch(/OCSP 签名验证失败/u);
  });

  it('空证据集合返回 checked:false 且不带 detail', () => {
    const verdict = Rfc3161Revocation.check({}, context);
    expect(verdict.checked).toBe(false);
    expect(verdict.revoked).toBe(false);
    expect(verdict.detail).toBeUndefined();
  });

  it('未知 OCSP responseType 时如实未检查', () => {
    const responseBytes = TestDer.sequence(
      TestDer.oid('1.2.3.4'),
      TestDer.octetString(Buffer.alloc(0)),
    );
    const response = TestDer.sequence(
      TestDer.tlv(0x0a, Buffer.from([0])),
      TestDer.context(0, responseBytes),
    ).toString('base64');
    expect(Rfc3161Revocation.checkOcsp(response, context).detail).toMatch(/responseType 不受支持/u);
  });
});

describe('attestkern-300d 验证器吊销与 nonce 分支', () => {
  const keys = TestX509.keys();
  const leaf = TestX509.selfSigned({
    commonName: 'TSA',
    serial: 42,
    extensions: [
      TestX509.extensionEku([EKU_TIME_STAMPING], true),
      TestX509.extensionKeyUsage({ digitalSignature: true }, true),
    ],
  });
  const payload = Buffer.from('attestkern-300d-verifier-payload');

  const tokenOf = (nonce?: number): string => {
    const eContent = TstFixture.tstInfo({
      hashedMessage: TstFixture.digest('sha256', payload),
      ...(nonce === undefined ? {} : { nonce }),
    });
    return TstFixture.token({
      eContent,
      signature: cryptoSign('sha256', eContent, leaf.keys.privateKey),
    }).toString('base64');
  };

  it('信任链叶子即固定根时吊销签发者回落信任根', () => {
    const verdict = Rfc3161Verifier.verify(tokenOf(), payload, {
      trust: { kind: 'chain', certificatePem: leaf.pem, chainPem: [], trustedRoots: [leaf.pem] },
      revocation: { crls: [crlOf(leaf, { entries: [TestDer.sequence(TestDer.integer(999))] }) ] },
      revocationIssuerPem: leaf.pem,
      now: GEN_TIME,
    });
    expect(verdict.signatureVerified).toBe(true);
    expect(verdict.chainTrusted).toBe(true);
    expect(verdict.revocationChecked).toBe(true);
  });

  it('证书信任输入 + 显式吊销签发者时同样可检查', () => {
    const verdict = Rfc3161Verifier.verify(tokenOf(), payload, {
      trust: { kind: 'certificate', certificatePem: leaf.pem },
      revocation: { crls: [crlOf(leaf, { entries: [TestDer.sequence(TestDer.integer(999))] })] },
      revocationIssuerPem: leaf.pem,
      now: GEN_TIME,
    });
    expect(verdict.revocationChecked).toBe(true);
  });

  it('吊销证据无法证明状态时判 untrusted', () => {
    const verdict = Rfc3161Verifier.verify(tokenOf(), payload, {
      trust: { kind: 'certificate', certificatePem: leaf.pem },
      revocation: { crls: [TestDer.sequence(TestDer.sequence(), TestDer.sequence()).toString('base64')] },
      now: GEN_TIME,
    });
    expect(verdict.status).toBe('untrusted');
    expect(verdict.problems.some((problem) => problem.code === 'ANCHOR_UNTRUSTED')).toBe(true);
  });

  it('信任链叶子即根且未给吊销签发者时以叶子自身作签发者，空证据判未检查', () => {
    const verdict = Rfc3161Verifier.verify(tokenOf(), payload, {
      trust: { kind: 'chain', certificatePem: leaf.pem, chainPem: [], trustedRoots: [leaf.pem] },
      revocation: {},
      now: GEN_TIME,
    });
    expect(verdict.status).toBe('untrusted');
    expect(verdict.problems[0]?.detail).toMatch(/未检查/u);
  });

  it('令牌带 nonce 而调用方不给 expectedNonce 时不进入 nonce 比较', () => {
    const verdict = Rfc3161Verifier.verify(tokenOf(7), payload, {
      trust: { kind: 'spki', publicKeyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() },
      now: GEN_TIME,
    });
    expect(verdict.nonceChecked).toBe(false);
    expect(verdict.status).not.toBe('malformed');
  });

  it('messageImprint 摘要长度与声明算法不符时判 imprint-mismatch', () => {
    const eContent = TstFixture.tstInfo({ hashedMessage: Buffer.alloc(20, 7) });
    const token = TstFixture.token({
      eContent,
      signature: cryptoSign('sha256', eContent, leaf.keys.privateKey),
    }).toString('base64');
    const verdict = Rfc3161Verifier.verify(token, payload, {
      trust: { kind: 'certificate', certificatePem: leaf.pem },
      now: GEN_TIME,
    });
    expect(verdict.status).toBe('imprint-mismatch');
    expect(verdict.imprintMatched).toBe(false);
  });
});
