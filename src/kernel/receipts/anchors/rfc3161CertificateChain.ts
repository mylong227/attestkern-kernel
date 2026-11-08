/**
 * RFC 3161 TSA 证书链校验（2026-11-08 收口）。
 *
 * ## 为什么需要它（此前只能证明「某把钥匙签了这份 TSTInfo」）
 *
 * `Rfc3161Verifier` 只验 CMS 签名与 messageImprint：没有证书链、有效期、EKU 校验，
 * 于是「谁签的」无法回答——一把任意自签钥匙也能得到 `verified`。本类把复核方**带外**提供的
 * 「叶子证书 + 中间链 + 固定信任根」变成可执行判据：
 *
 *  1. **信任根显式固定**：`trustedRoots` 必须非空，且链必须终止于其中一张（按证书 DER 的
 *     SHA-256 比对）。令牌自带的自签根**不算**信任根——否则伪造者自带根即可自证；
 *  2. **签名链**：叶子 → 中间 → 根逐级 `X509Certificate.verify(issuer.publicKey)`；域名匹配
 *     不适用（时间戳证书不做主机名验证），但 issuer/subject 必须首尾相接；
 *  3. **有效期**：路径上每张证书在 **genTime** 时刻都必须处于 `[validFrom, validTo]`；
 *  4. **EKU**：叶子证书必须含 `id-kp-timeStamping`（1.3.6.1.5.5.7.3.8）且该扩展为 **critical**
 *     （RFC 3161 §2.3）；这是「时间戳专用证书」与「普通 TLS 证书」的区分点，也是最常见的
 *     误用（拿 HTTPS 证书签时间戳）；
 *  5. **KeyUsage**：叶子证书必须含 keyUsage 且 `digitalSignature` 或 `nonRepudiation` 置位
 *     （RFC 3161 §2.3）；
 *  6. **TSA policy（可选）**：调用方给 `policies` 时，TSTInfo.policy 必须在名单内；
 *  7. **叶子不得是 CA**（`basicConstraints.cA == false`）——CA 证书签时间戳同样属误用。
 *
 * ## 明确**不**做（诚实边界）
 *
 *  - CRL / OCSP 吊销查询（离线复核器不发网络请求；需要吊销结论请由调用方带外提供并自行裁决）；
 *  - 证书策略链（policy mapping / policy constraints）的完整 RFC 5280 处理；
 *  - 名称约束、路径长度约束（root CA 已在 trust 输入里显式固定，风险面由调用方承担）。
 *
 * 所有解析都有上限（证书数 16 / DER 节点由 {@link DerElement} 限制）；不抛裸异常，
 * 失败一律转成 `{ok:false, detail}` 供上层落 `ANCHOR_UNTRUSTED`。
 */
import { createHash, X509Certificate } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { DerElement } from './derElement.ts';
import { DerError } from './derError.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';

/** EKU：id-kp-timeStamping（RFC 3161 §2.3）。 */
const EKU_TIME_STAMPING = '1.3.6.1.5.5.7.3.8';

/** X.509 扩展 OID。 */
const OID_KEY_USAGE = '2.5.29.15';
const OID_EXT_KEY_USAGE = '2.5.29.37';
const OID_BASIC_CONSTRAINTS = '2.5.29.19';

/** 证书链最大长度（叶子 + 中间 + 根；超过即拒绝，防构造超长链做 CPU 放大）。 */
const MAX_CHAIN_LENGTH = 16;

/** 链校验输入（全部来自复核方带外信任材料）。 */
export interface Rfc3161ChainInput {
  /** 叶子证书（TSA 签名证书）PEM。 */
  readonly certificatePem: string;
  /** 中间证书 PEM（顺序不限；构建链时按 issuer/subject 匹配）。 */
  readonly chainPem: readonly string[];
  /** 固定信任根 PEM（必须非空；链必须终止于其中一张）。 */
  readonly trustedRoots: readonly string[];
  /** 允许的 TSA policy OID（可选；给出即强校验 TSTInfo.policy）。 */
  readonly policies?: readonly string[] | undefined;
}

/** 链校验结论。 */
export interface Rfc3161ChainVerdict {
  /** 是否通过（全部判据为真）。 */
  readonly ok: boolean;
  /** 叶子证书公钥（通过时给出；未通过时为 undefined）。 */
  readonly leafKey: KeyObject | undefined;
  /** 叶子公钥指纹（SPKI DER 的 SHA-256，冒号大写十六进制）。 */
  readonly leafFingerprint: string | undefined;
  /** 信任根 DER 的 SHA-256 指纹（通过时给出）。 */
  readonly rootFingerprint: string | undefined;
  /** 链长度（叶子 + 中间 + 根）。 */
  readonly depth: number;
  /** 失败原因（`ok` 为 true 时为空）。 */
  readonly detail: string | undefined;
  /** 叶子证书 PEM（通过时给出；吊销检查需要）。 */
  readonly leafCertificatePem?: string | undefined;
  /** 直接签发者证书 PEM（通过时给出；CRL/OCSP 验签需要）。 */
  readonly issuerCertificatePem?: string | undefined;
}

/** 一条已解析的证书（X509Certificate + DER）。 */
interface ParsedCertificate {
  readonly certificate: X509Certificate;
  readonly der: Buffer;
  readonly derFingerprint: string;
}

/** 扩展读取结果。 */
interface CertificateExtensions {
  /** EKU OID 列表（无该扩展时为空）。 */
  readonly extKeyUsage: readonly string[];
  /** EKU 扩展是否 critical。 */
  readonly extKeyUsageCritical: boolean;
  /** keyUsage 原始位（无该扩展时为 undefined）。 */
  readonly keyUsage: Buffer | undefined;
  /** basicConstraints.cA（无该扩展时为 false）。 */
  readonly basicConstraintsCa: boolean;
}

/** TSA 证书链校验器（纯静态，无状态）。 */
export class Rfc3161CertificateChain {
  private constructor() {}

  /**
   * 校验 TSA 证书链。
   *
   * @param input 叶子/中间/信任根 PEM 与可选 policy 名单。
   * @param at 校验时刻（时间戳场景传 genTime；证书有效期按它判）。
   * @param policyOid TSTInfo.policy（给了 `input.policies` 时必须匹配）。
   * @returns 结论（不抛异常）。
   */
  public static validate(
    input: Rfc3161ChainInput,
    at: Date,
    policyOid: string | undefined,
  ): Rfc3161ChainVerdict {
    const fail = (detail: string): Rfc3161ChainVerdict => ({
      ok: false,
      leafKey: undefined,
      leafFingerprint: undefined,
      rootFingerprint: undefined,
      depth: 0,
      detail,
    });
    if (Number.isNaN(at.getTime())) {
      return fail(KernelTexts.get('rfc3161CertificateChain.validate.result.1'));
    }
    if (input.trustedRoots.length === 0) {
      return fail(KernelTexts.get('rfc3161CertificateChain.validate.result.2'));
    }
    let leaf: ParsedCertificate;
    let candidates: ParsedCertificate[];
    let roots: ParsedCertificate[];
    try {
      leaf = Rfc3161CertificateChain.parsePem(input.certificatePem, KernelTexts.get('rfc3161CertificateChain.validate.text.1'));
      candidates = input.chainPem.map((pem, index) =>
        Rfc3161CertificateChain.parsePem(pem, KernelTexts.get('rfc3161CertificateChain.validate.text.2', { arg0: String(index) })),
      );
      roots = input.trustedRoots.map((pem, index) =>
        Rfc3161CertificateChain.parsePem(pem, KernelTexts.get('rfc3161CertificateChain.validate.text.3', { arg0: String(index) })),
      );
    } catch (error) {
      return fail(
        KernelTexts.get('rfc3161CertificateChain.validate.result.3', { arg0: String(error instanceof Error ? error.message : String(error)) }),
      );
    }
    const trustedFingerprints = new Set(roots.map((root) => root.derFingerprint));
    // 候选签发者 = 中间链 + 固定信任根：根既是「终止条件」也是「上一级签发者」。
    const issuers = [...candidates, ...roots];
    const path: ParsedCertificate[] = [leaf];
    let current = leaf;
    let root: ParsedCertificate | undefined = undefined;
    for (let depth = 0; depth < MAX_CHAIN_LENGTH; depth += 1) {
      if (trustedFingerprints.has(current.derFingerprint)) {
        root = current;
        break;
      }
      const issuer = issuers.find(
        (candidate) =>
          candidate.certificate.subject === current.certificate.issuer &&
          Rfc3161CertificateChain.issuedBy(current, candidate),
      );
      if (issuer === undefined) {
        return fail(
          KernelTexts.get('rfc3161CertificateChain.validate.result.4', { arg0: String(current.certificate.subject) }) +
            KernelTexts.get('rfc3161CertificateChain.validate.result.5'),
        );
      }
      path.push(issuer);
      current = issuer;
    }
    if (root === undefined) {
      return fail(KernelTexts.get('rfc3161CertificateChain.validate.result.6', { arg0: String(MAX_CHAIN_LENGTH) }));
    }

    for (const item of path) {
      const notBefore = Date.parse(item.certificate.validFrom);
      const notAfter = Date.parse(item.certificate.validTo);
      if (Number.isNaN(notBefore) || Number.isNaN(notAfter)) {
        return fail(KernelTexts.get('rfc3161CertificateChain.validate.result.7', { arg0: String(item.certificate.subject) }));
      }
      if (at.getTime() < notBefore || at.getTime() > notAfter) {
        return fail(
          KernelTexts.get('rfc3161CertificateChain.validate.result.8', { arg0: String(item.certificate.subject) }) +
            KernelTexts.get('rfc3161CertificateChain.validate.result.1_2', { arg0: String(item.certificate.validFrom), arg1: String(item.certificate.validTo) }),
        );
      }
    }

    let extensions: CertificateExtensions;
    try {
      extensions = Rfc3161CertificateChain.extensionsOf(leaf.der);
    } catch (error) {
      return fail(
        KernelTexts.get('rfc3161CertificateChain.validate.result.9', { arg0: String(error instanceof Error ? error.message : String(error)) }),
      );
    }
    if (extensions.basicConstraintsCa) {
      return fail(
        KernelTexts.get('rfc3161CertificateChain.validate.result.10'),
      );
    }
    if (!extensions.extKeyUsage.includes(EKU_TIME_STAMPING)) {
      return fail(
        KernelTexts.get('rfc3161CertificateChain.validate.result.11'),
      );
    }
    if (!extensions.extKeyUsageCritical) {
      return fail(KernelTexts.get('rfc3161CertificateChain.validate.result.12'));
    }
    if (extensions.keyUsage === undefined) {
      return fail(KernelTexts.get('rfc3161CertificateChain.validate.result.13'));
    }
    const usage = Rfc3161CertificateChain.keyUsageBits(extensions.keyUsage);
    if (!usage.digitalSignature && !usage.nonRepudiation) {
      return fail(KernelTexts.get('rfc3161CertificateChain.validate.result.14'));
    }
    if (input.policies !== undefined && input.policies.length > 0) {
      if (policyOid === undefined || !input.policies.includes(policyOid)) {
        return fail(
          KernelTexts.get('rfc3161CertificateChain.validate.result.15', { arg0: String(policyOid ?? KernelTexts.get('rfc3161CertificateChain.validate.text.1_2')), arg1: String(input.policies.join(', ')) }),
        );
      }
    }
    return {
      ok: true,
      leafKey: leaf.certificate.publicKey,
      leafFingerprint: Rfc3161CertificateChain.spkiFingerprint(leaf.certificate.publicKey),
      rootFingerprint: Rfc3161CertificateChain.spkiFingerprint(root.certificate.publicKey),
      depth: path.length,
      detail: undefined,
      leafCertificatePem: leaf.certificate.toString(),
      ...(path[1] !== undefined
        ? { issuerCertificatePem: path[1].certificate.toString() }
        : {}),
    };
  }

  /**
   * PEM → 证书 + DER 指纹（解析失败抛出可读错误）。
   * @param pem PEM 文本。
   * @param label 错误信息用的角色名。
   * @returns 解析结果。
   */
  private static parsePem(pem: string, label: string): ParsedCertificate {
    if (pem.trim() === '') throw new Error(KernelTexts.get('rfc3161CertificateChain.parsePem.error.1', { arg0: String(label) }));
    const certificate = new X509Certificate(pem);
    const der = certificate.raw;
    return {
      certificate,
      der,
      derFingerprint: createHash('sha256').update(der).digest('hex'),
    };
  }

  /**
   * 判断 `child` 的签名是否由 `issuer` 的公钥签发。
   * @param child 被签发证书。
   * @param issuer 候选签发者。
   * @returns 验证通过返回 true（任何异常都视为不通过）。
   */
  private static issuedBy(child: ParsedCertificate, issuer: ParsedCertificate): boolean {
    try {
      return child.certificate.verify(issuer.certificate.publicKey);
    } catch {
      return false;
    }
  }

  /**
   * 读取叶子证书的 EKU / keyUsage 扩展。
   *
   * 为什么手写 DER：`node:crypto` 的 `X509Certificate` 不暴露 extendedKeyUsage，也不暴露
   * keyUsage 的原始位——而这两项正是 RFC 3161 对 TSA 证书的硬要求。
   * @param der 证书 DER。
   * @returns 扩展读取结果（缺失项给空/undefined）。
   * @throws DerError 结构畸形时抛出。
   */
  private static extensionsOf(der: Buffer): CertificateExtensions {
    const certificate = DerElement.parseSingle(der, 'Certificate');
    DerElement.expect(certificate, 0x30, 'Certificate');
    const tbs = DerElement.expect(certificate.children[0], 0x30, 'TBSCertificate');
    const extensionsWrapper = tbs.children.find((child) => child.isContext(3));
    if (extensionsWrapper === undefined) {
      return {
        extKeyUsage: [],
        extKeyUsageCritical: false,
        keyUsage: undefined,
        basicConstraintsCa: false,
      };
    }
    const extensions = DerElement.expect(
      extensionsWrapper.children[0],
      0x30,
      'TBSCertificate.extensions',
    );
    let extKeyUsage: readonly string[] = [];
    let extKeyUsageCritical = false;
    let keyUsage: Buffer | undefined = undefined;
    let basicConstraintsCa = false;
    for (const entry of extensions.children) {
      const fields = entry.children;
      const oid = DerElement.expect(fields[0], 0x06, 'Extension.extnID').oid();
      let cursor = 1;
      let critical = false;
      if (fields[cursor] !== undefined && fields[cursor]!.tag === 0x01) {
        critical = fields[cursor]!.content.length > 0 && fields[cursor]!.content[0] !== 0x00;
        cursor += 1;
      }
      const value = DerElement.expect(fields[cursor], 0x04, 'Extension.extnValue').octetString();
      if (oid === OID_EXT_KEY_USAGE) {
        const sequence = DerElement.parseSingle(value, 'ExtKeyUsageSyntax');
        DerElement.expect(sequence, 0x30, 'ExtKeyUsageSyntax');
        extKeyUsage = sequence.children.map((child) =>
          DerElement.expect(child, 0x06, 'KeyPurposeId').oid(),
        );
        extKeyUsageCritical = critical;
      } else if (oid === OID_KEY_USAGE) {
        keyUsage = value;
      } else if (oid === OID_BASIC_CONSTRAINTS) {
        basicConstraintsCa = Rfc3161CertificateChain.basicConstraintsCaOf(value);
      }
    }
    return { extKeyUsage, extKeyUsageCritical, keyUsage, basicConstraintsCa };
  }

  /**
   * 解析 basicConstraints 的 cA 位。
   *
   * `BasicConstraints ::= SEQUENCE { cA BOOLEAN DEFAULT FALSE, pathLenConstraint INTEGER OPTIONAL }`
   * （RFC 5280 §4.2.1.9）。为什么不直接用 `X509Certificate.ca`：Node/OpenSSL 对
   * **非自签** CA 证书的 `ca` 判定口径不稳定（实测同一份合规 CA 证书返回 false），
   * 而「叶子不得是 CA」是 RFC 3161 的硬要求，不能依赖不可靠的 getter。
   * @param value 扩展值（DER）。
   * @returns cA 位。
   * @throws DerError 结构畸形时抛出。
   */
  private static basicConstraintsCaOf(value: Buffer): boolean {
    const sequence = DerElement.parseSingle(value, 'BasicConstraints');
    DerElement.expect(sequence, 0x30, 'BasicConstraints');
    const first = sequence.children[0];
    if (first === undefined || first.tag !== 0x01) return false;
    if (first.constructed) throw new DerError(KernelTexts.get('rfc3161CertificateChain.basicConstraintsCaOf.error.1'));
    return first.content.length > 0 && first.content[0] !== 0x00;
  }

  /**
   * 解析 keyUsage BIT STRING 的前两个语义位。
   * @param bitString DER BIT STRING 内容（tag 0x03 的 content：首字节为 unused bits）。
   * @returns `{digitalSignature, nonRepudiation}`。
   * @throws DerError 结构畸形时抛出。
   */
  private static keyUsageBits(bitString: Buffer): {
    readonly digitalSignature: boolean;
    readonly nonRepudiation: boolean;
  } {
    const element = DerElement.parseSingle(bitString, 'KeyUsage');
    DerElement.expect(element, 0x03, 'KeyUsage');
    if (element.constructed) throw new DerError(KernelTexts.get('rfc3161CertificateChain.keyUsageBits.error.1'));
    if (element.content.length < 2) throw new DerError(KernelTexts.get('rfc3161CertificateChain.keyUsageBits.error.2'));
    const bits = element.content[1]!;
    return {
      digitalSignature: (bits & 0x80) !== 0,
      nonRepudiation: (bits & 0x40) !== 0,
    };
  }

  /**
   * 公钥指纹（SPKI DER 的 SHA-256，冒号大写十六进制）。
   * @param key 公钥。
   * @returns 指纹文本。
   */
  private static spkiFingerprint(key: KeyObject): string {
    const exported = key.export({ type: 'spki', format: 'der' });
    const bytes = Buffer.isBuffer(exported) ? exported : Buffer.from(exported);
    const hex = createHash('sha256').update(bytes).digest('hex').toUpperCase();
    const pairs: string[] = [];
    for (let index = 0; index < hex.length; index += 2) pairs.push(hex.slice(index, index + 2));
    return pairs.join(':');
  }
}
