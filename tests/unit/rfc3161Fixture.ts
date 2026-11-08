/**
 * RFC 3161 测试夹具：**手写最小 DER 编码器** + TimeStampResp/TSTInfo/CMS 构造器。
 *
 * 为什么不用 X.509 fixture：验证器的信任输入设计成 SPKI/证书二选一，签名路径用
 * `node:crypto` 现场生成 RSA/ECDSA 密钥即可证明「真的验了签」；证书信任路径只需
 * 证明非法 PEM fail-closed。该夹具只编码本组用例需要的形态，不追求通用 ASN.1 库。
 */
import { createHash } from 'node:crypto';

/** 最小 DER 编码器（定长、单字节标签；仅测试用）。 */
export class TestDer {
  private constructor() {}

  /**
   * TLV 编码。
   * @param tag 标签字节。
   * @param content 内容字节。
   * @returns DER 元素。
   */
  public static tlv(tag: number, content: Buffer): Buffer {
    return Buffer.concat([Buffer.from([tag]), TestDer.length(content.length), content]);
  }

  /**
   * DER 长度头（< 128 单字节，否则长式）。
   * @param value 内容长度。
   * @returns 长度头。
   */
  public static length(value: number): Buffer {
    if (value < 0x80) return Buffer.from([value]);
    const bytes: number[] = [];
    let remaining = value;
    while (remaining > 0) {
      bytes.unshift(remaining & 0xff);
      remaining = Math.floor(remaining / 256);
    }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
  }

  /** SEQUENCE（0x30）。 */
  public static sequence(...parts: readonly Buffer[]): Buffer {
    return TestDer.tlv(0x30, Buffer.concat(parts));
  }

  /** SET（0x31）。 */
  public static set(...parts: readonly Buffer[]): Buffer {
    return TestDer.tlv(0x31, Buffer.concat(parts));
  }

  /** 非负 INTEGER（最小补码）。 */
  public static integer(value: number): Buffer {
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(`TestDer.integer 只接受非负整数（收到 ${String(value)}）`);
    }
    const bytes: number[] = [];
    let remaining = value;
    if (remaining === 0) bytes.push(0);
    while (remaining > 0) {
      bytes.unshift(remaining & 0xff);
      remaining = Math.floor(remaining / 256);
    }
    if ((bytes[0]! & 0x80) !== 0) bytes.unshift(0);
    return TestDer.tlv(0x02, Buffer.from(bytes));
  }

  /** OBJECT IDENTIFIER（点分文本）。 */
  public static oid(dotted: string): Buffer {
    const arcs = dotted.split('.').map((part) => Number(part));
    if (arcs.length < 2 || arcs.some((arc) => !Number.isInteger(arc) || arc < 0)) {
      throw new Error(`TestDer.oid 需要合法的点分 OID：${dotted}`);
    }
    const values = [arcs[0]! * 40 + arcs[1]!, ...arcs.slice(2)];
    const bytes: number[] = [];
    for (const value of values) {
      const chunk: number[] = [value & 0x7f];
      let remaining = Math.floor(value / 128);
      while (remaining > 0) {
        chunk.unshift((remaining & 0x7f) | 0x80);
        remaining = Math.floor(remaining / 128);
      }
      bytes.push(...chunk);
    }
    return TestDer.tlv(0x06, Buffer.from(bytes));
  }

  /** OCTET STRING（0x04）。 */
  public static octetString(bytes: Buffer): Buffer {
    return TestDer.tlv(0x04, bytes);
  }

  /** GeneralizedTime（0x18）。 */
  public static generalizedTime(text: string): Buffer {
    return TestDer.tlv(0x18, Buffer.from(text, 'ascii'));
  }

  /** context [n] 显式/隐式构造包装（0xA0|n）。 */
  public static context(number: number, content: Buffer): Buffer {
    return TestDer.tlv(0xa0 | number, content);
  }

  /** AlgorithmIdentifier（SEQUENCE { OID }，无参数）。 */
  public static algorithm(oid: string): Buffer {
    return TestDer.sequence(TestDer.oid(oid));
  }
}

/** TimeStampResp / TSTInfo / CMS 构造器（测试用）。 */
export class TstFixture {
  /** 固定 genTime（UTC GeneralizedTime 原文）。 */
  public static readonly GEN_TIME = '20261108120000Z';

  /** 测试用 policy OID（任意值；验证器只解析不校验 policy）。 */
  public static readonly POLICY_OID = '1.2.3.4.1';

  /** SHA-256 OID。 */
  public static readonly SHA256_OID = '2.16.840.1.101.3.4.2.1';

  /** SHA-384 OID。 */
  public static readonly SHA384_OID = '2.16.840.1.101.3.4.2.2';

  /** SHA-512 OID。 */
  public static readonly SHA512_OID = '2.16.840.1.101.3.4.2.3';

  /** SHA-1 OID（故意不支持，验证 `ANCHOR_UNSUPPORTED_HASH`）。 */
  public static readonly SHA1_OID = '1.3.14.3.2.26';

  /** sha256WithRSAEncryption。 */
  public static readonly RSA_SHA256_OID = '1.2.840.113549.1.1.11';

  /** sha384WithRSAEncryption。 */
  public static readonly RSA_SHA384_OID = '1.2.840.113549.1.1.12';

  /** sha512WithRSAEncryption。 */
  public static readonly RSA_SHA512_OID = '1.2.840.113549.1.1.13';

  /** ecdsa-with-SHA256。 */
  public static readonly ECDSA_SHA256_OID = '1.2.840.10045.4.3.2';

  /** id-signedData。 */
  public static readonly SIGNED_DATA_OID = '1.2.840.113549.1.7.2';

  /** id-ct-TSTInfo。 */
  public static readonly TST_INFO_OID = '1.2.840.113549.1.9.16.1.4';

  /** id-messageDigest。 */
  public static readonly MESSAGE_DIGEST_OID = '1.2.840.113549.1.9.4';

  /** id-contentType。 */
  public static readonly CONTENT_TYPE_OID = '1.2.840.113549.1.9.3';

  private constructor() {}

  /** 计算摘要。 */
  public static digest(algorithm: 'sha256' | 'sha384' | 'sha512', bytes: Buffer): Buffer {
    return createHash(algorithm).update(bytes).digest();
  }

  /**
   * TSTInfo DER。
   * @param input hashedMessage/hashOid/genTime/version。
   * @returns TSTInfo 字节（即 CMS eContent）。
   */
  public static tstInfo(input: {
    readonly hashedMessage: Buffer;
    readonly hashOid?: string;
    readonly genTime?: string;
    readonly version?: number;
    /** 可选 nonce（TSTInfo 第 7 个字段；放在 genTime 之后）。 */
    readonly nonce?: number;
  }): Buffer {
    return TestDer.sequence(
      TestDer.integer(input.version ?? 1),
      TestDer.oid(TstFixture.POLICY_OID),
      TestDer.sequence(
        TestDer.algorithm(input.hashOid ?? TstFixture.SHA256_OID),
        TestDer.octetString(input.hashedMessage),
      ),
      TestDer.integer(42),
      TestDer.generalizedTime(input.genTime ?? TstFixture.GEN_TIME),
      ...(input.nonce !== undefined ? [TestDer.integer(input.nonce)] : []),
    );
  }

  /**
   * SignerInfo DER（sid = issuerAndSerialNumber；issuer 为空 Name）。
   * @param input 签名、算法 OID、可选 signedAttrs（属性 DER 列表）。
   * @returns SignerInfo 字节。
   */
  public static signerInfo(input: {
    readonly signature: Buffer;
    readonly digestOid?: string;
    readonly signatureOid?: string;
    readonly signedAttrs?: readonly Buffer[] | undefined;
  }): Buffer {
    const signedAttrsField =
      input.signedAttrs === undefined ? [] : [TestDer.context(0, Buffer.concat(input.signedAttrs))];
    return TestDer.sequence(
      TestDer.integer(1),
      TestDer.sequence(TestDer.sequence(), TestDer.integer(9)),
      TestDer.algorithm(input.digestOid ?? TstFixture.SHA256_OID),
      ...signedAttrsField,
      TestDer.algorithm(input.signatureOid ?? TstFixture.RSA_SHA256_OID),
      TestDer.octetString(input.signature),
    );
  }

  /** signedAttrs 的签名输入（DER SET OF Attribute，0x31）。 */
  public static signedAttrsSet(attributes: readonly Buffer[]): Buffer {
    return TestDer.set(...attributes);
  }

  /** messageDigest 属性。 */
  public static messageDigestAttribute(digest: Buffer): Buffer {
    return TestDer.sequence(
      TestDer.oid(TstFixture.MESSAGE_DIGEST_OID),
      TestDer.set(TestDer.octetString(digest)),
    );
  }

  /** contentType 属性（真实 TSA 常见；验证器应忽略未知属性）。 */
  public static contentTypeAttribute(): Buffer {
    return TestDer.sequence(
      TestDer.oid(TstFixture.CONTENT_TYPE_OID),
      TestDer.set(TestDer.oid(TstFixture.TST_INFO_OID)),
    );
  }

  /**
   * TimeStampToken（CMS ContentInfo(SignedData)）。
   * @param input eContent、signerInfo、可选 certificates（[0] IMPLICIT 集合）。
   * @returns TimeStampToken 字节。
   */
  public static signedData(input: {
    readonly eContent: Buffer;
    readonly signerInfo: Buffer;
    readonly certificates?: readonly Buffer[] | undefined;
  }): Buffer {
    const encap = TestDer.sequence(
      TestDer.oid(TstFixture.TST_INFO_OID),
      TestDer.context(0, TestDer.octetString(input.eContent)),
    );
    const certificateField =
      input.certificates === undefined || input.certificates.length === 0
        ? []
        : [TestDer.context(0, Buffer.concat(input.certificates))];
    const signedData = TestDer.sequence(
      TestDer.integer(3),
      TestDer.set(TestDer.algorithm(TstFixture.SHA256_OID)),
      encap,
      ...certificateField,
      TestDer.set(input.signerInfo),
    );
    return TestDer.sequence(
      TestDer.oid(TstFixture.SIGNED_DATA_OID),
      TestDer.context(0, signedData),
    );
  }

  /**
   * TimeStampResp（PKIStatusInfo + 可选 timeStampToken）。
   * @param input status（默认 0 granted）与 token（省略即「status-only 响应」）。
   * @returns TimeStampResp 字节。
   */
  public static timeStampResponse(input: {
    readonly status?: number;
    readonly token?: Buffer | undefined;
  } = {}): Buffer {
    const tokenField = input.token === undefined ? [] : [input.token];
    return TestDer.sequence(
      TestDer.sequence(TestDer.integer(input.status ?? 0)),
      ...tokenField,
    );
  }

  /**
   * 完整可验证令牌（eContent + 已签 SignerInfo → TimeStampResp）。
   * @param input eContent、signature、算法 OID、signedAttrs。
   * @returns TimeStampResp 字节。
   */
  public static token(input: {
    readonly eContent: Buffer;
    readonly signature: Buffer;
    readonly digestOid?: string;
    readonly signatureOid?: string;
    readonly signedAttrs?: readonly Buffer[] | undefined;
    readonly certificates?: readonly Buffer[] | undefined;
    readonly status?: number;
  }): Buffer {
    const signerInfo = TstFixture.signerInfo({
      signature: input.signature,
      ...(input.digestOid !== undefined ? { digestOid: input.digestOid } : {}),
      ...(input.signatureOid !== undefined ? { signatureOid: input.signatureOid } : {}),
      ...(input.signedAttrs !== undefined ? { signedAttrs: input.signedAttrs } : {}),
    });
    const token = TstFixture.signedData({
      eContent: input.eContent,
      signerInfo,
      ...(input.certificates !== undefined ? { certificates: input.certificates } : {}),
    });
    return TstFixture.timeStampResponse({
      ...(input.status !== undefined ? { status: input.status } : {}),
      token,
    });
  }
}
