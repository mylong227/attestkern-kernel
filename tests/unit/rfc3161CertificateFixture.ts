/**
 * X.509 测试证书夹具：**手写最小 DER 证书编码器**（不引第三方库、不依赖 openssl/docker）。
 *
 * 为什么需要：RFC 3161 证书链校验必须用**真实证书**证明「链、有效期、EKU、keyUsage」四条判据，
 * 而 `node:crypto` 只能解析/验签、不能签发。本夹具用 `node:crypto` 生成 RSA 密钥、对
 * TBSCertificate 做真实 SHA-256 签名，再拼成标准 DER——Node 的 `X509Certificate` 能解析并
 * `verify()`，于是链校验走的是与生产同一条密码学路径。
 *
 * 覆盖范围（只编码本组用例需要的形态）：v3、RSA-SHA256、单 CN 主题、UTCTime 有效期、
 * EKU / keyUsage / basicConstraints 三个扩展。**不是通用 ASN.1 库**。
 */
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

import { TestDer } from './rfc3161Fixture.ts';

/** RSA-SHA256 签名算法（1.2.840.113549.1.1.11）。 */
const RSA_SHA256 = '1.2.840.113549.1.1.11';

/** CN（2.5.4.3）。 */
const OID_CN = '2.5.4.3';

/** OID：扩展。 */
const OID_EXT_KEY_USAGE = '2.5.29.37';
const OID_KEY_USAGE = '2.5.29.15';
const OID_BASIC_CONSTRAINTS = '2.5.29.19';

/** 一对 RSA 密钥。 */
export interface TestKeys {
  readonly publicKey: KeyObject;
  readonly privateKey: KeyObject;
  /** SPKI DER（证书的 subjectPublicKeyInfo 内容）。 */
  readonly spkiDer: Buffer;
}

/** 一张已签发证书。 */
export interface TestCert {
  readonly pem: string;
  readonly der: Buffer;
  readonly keys: TestKeys;
  readonly commonName: string;
}

/** 签发参数。 */
export interface IssueOptions {
  readonly commonName: string;
  readonly serial?: number;
  /** UTCTime 文本（`YYMMDDHHMMSSZ`；1950–2049 区间）。 */
  readonly notBefore?: string;
  readonly notAfter?: string;
  /** 扩展 DER 列表（用 {@link TestX509} 的工厂构造）。 */
  readonly extensions?: readonly Buffer[];
}

/** 手写 X.509 证书工厂（测试专用）。 */
export class TestX509 {
  private constructor() {}

  /**
   * 生成一对 RSA-2048 密钥。
   * @returns 密钥材料。
   */
  public static keys(): TestKeys {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const spki = pair.publicKey.export({ type: 'spki', format: 'der' });
    return {
      publicKey: pair.publicKey,
      privateKey: pair.privateKey,
      spkiDer: Buffer.isBuffer(spki) ? spki : Buffer.from(spki),
    };
  }

  /**
   * 自签证书（CA / 信任根）。
   * @param options 主题与扩展。
   * @returns 证书。
   */
  public static selfSigned(options: IssueOptions): TestCert {
    const keys = TestX509.keys();
    const tbs = TestX509.tbs(options.commonName, options, keys, options.commonName);
    return TestX509.assemble(tbs, keys.privateKey, keys, options.commonName);
  }

  /**
   * 由既有 CA 签发的证书。
   * @param options 主题与扩展。
   * @param issuer 签发者（其私钥签 TBS）。
   * @returns 证书。
   */
  public static issued(options: IssueOptions, issuer: TestCert): TestCert {
    const keys = TestX509.keys();
    const tbs = TestX509.tbs(options.commonName, options, keys, issuer.commonName);
    return TestX509.assemble(tbs, issuer.keys.privateKey, keys, options.commonName);
  }

  /**
   * 构造 EKU 扩展。
   * @param oids EKU OID 列表。
   * @param critical 是否 critical（RFC 3161 要求 true）。
   * @returns 扩展 DER。
   */
  public static extensionEku(oids: readonly string[], critical: boolean): Buffer {
    const value = TestDer.sequence(...oids.map((oid) => TestDer.oid(oid)));
    return TestX509.extension(OID_EXT_KEY_USAGE, critical, value);
  }

  /**
   * 构造 keyUsage 扩展。
   * @param flags 需要置位的用途位。
   * @param critical 是否 critical。
   * @returns 扩展 DER。
   */
  public static extensionKeyUsage(
    flags: {
      readonly digitalSignature?: boolean;
      readonly nonRepudiation?: boolean;
      readonly keyCertSign?: boolean;
    },
    critical: boolean,
  ): Buffer {
    const bits =
      (flags.digitalSignature === true ? 0x80 : 0) |
      (flags.nonRepudiation === true ? 0x40 : 0) |
      (flags.keyCertSign === true ? 0x04 : 0);
    const value = TestDer.tlv(0x03, Buffer.from([0x07, bits]));
    return TestX509.extension(OID_KEY_USAGE, critical, value);
  }

  /**
   * 构造 basicConstraints 扩展（CA 用）。
   * @param critical 是否 critical。
   * @param pathLen 可选的 pathLenConstraint（允许的下级 CA 层数）。
   * @returns 扩展 DER。
   */
  public static extensionCa(critical: boolean, pathLen?: number): Buffer {
    const value = TestDer.sequence(
      TestDer.tlv(0x01, Buffer.from([0xff])),
      ...(pathLen === undefined ? [] : [TestDer.integer(pathLen)]),
    );
    return TestX509.extension(OID_BASIC_CONSTRAINTS, critical, value);
  }

  /**
   * 构造一条扩展。
   * @param oid 扩展 OID。
   * @param critical 是否 critical。
   * @param value 扩展值（DER）。
   * @returns Extension DER。
   */
  private static extension(oid: string, critical: boolean, value: Buffer): Buffer {
    return TestDer.sequence(
      TestDer.oid(oid),
      ...(critical ? [TestDer.tlv(0x01, Buffer.from([0xff]))] : []),
      TestDer.octetString(value),
    );
  }

  /**
   * 构造 TBSCertificate。
   * @param subject CN。
   * @param options 序列号/有效期/扩展。
   * @param keys 主体密钥。
   * @param issuerCn 签发者 CN。
   * @returns TBS DER。
   */
  private static tbs(
    subject: string,
    options: IssueOptions,
    keys: TestKeys,
    issuerCn: string,
  ): Buffer {
    return TestDer.sequence(
      TestDer.context(0, TestDer.integer(2)),
      TestDer.integer(options.serial ?? 1),
      TestX509.signatureAlgorithm(),
      TestX509.name(issuerCn),
      TestDer.sequence(
        TestDer.tlv(0x17, Buffer.from(options.notBefore ?? '250101000000Z', 'ascii')),
        TestDer.tlv(0x17, Buffer.from(options.notAfter ?? '350101000000Z', 'ascii')),
      ),
      TestX509.name(subject),
      keys.spkiDer,
      ...(options.extensions === undefined || options.extensions.length === 0
        ? []
        : [TestDer.context(3, TestDer.sequence(...options.extensions))]),
    );
  }

  /**
   * 用签发者私钥签 TBS 并拼成完整 Certificate。
   * @param tbs TBS DER。
   * @param signingKey 签发者私钥。
   * @param keys 主体密钥。
   * @param commonName 主体 CN（返回对象用）。
   * @returns 证书。
   */
  private static assemble(
    tbs: Buffer,
    signingKey: KeyObject,
    keys: TestKeys,
    commonName: string,
  ): TestCert {
    const signature = cryptoSign('sha256', tbs, signingKey);
    const der = TestDer.sequence(
      tbs,
      TestX509.signatureAlgorithm(),
      TestDer.tlv(0x03, Buffer.concat([Buffer.from([0x00]), signature])),
    );
    const pem = `-----BEGIN CERTIFICATE-----\n${der
      .toString('base64')
      .match(/.{1,64}/gu)!
      .join('\n')}\n-----END CERTIFICATE-----\n`;
    return { pem, der, keys, commonName };
  }

  /**
   * RSA-SHA256 AlgorithmIdentifier（含 NULL 参数）。
   * @returns 算法标识 DER。
   */
  private static signatureAlgorithm(): Buffer {
    return TestDer.sequence(TestDer.oid(RSA_SHA256), TestDer.tlv(0x05, Buffer.alloc(0)));
  }

  /**
   * 单 CN 主题/签发者 Name。
   * @param commonName CN 文本。
   * @returns Name DER。
   */
  private static name(commonName: string): Buffer {
    return TestDer.sequence(
      TestDer.set(
        TestDer.sequence(TestDer.oid(OID_CN), TestDer.tlv(0x0c, Buffer.from(commonName, 'utf8'))),
      ),
    );
  }
}
