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
 *  7. **叶子不得是 CA**（`basicConstraints.cA == false`）——CA 证书签时间戳同样属误用；
 *  8. **签发者必须是 CA**：路径上除叶子与信任锚外的每张证书都要求 `basicConstraints.cA=true`，
 *     `keyUsage` 存在时必须含 `keyCertSign`，并实施 `pathLenConstraint`（RFC 5280 §4.2.1.9）。
 *     这是 2026-12-12 CR4 补的：只验签时，任何一张被真实中间 CA 签发的普通 TLS 叶子证书
 *     都能被拿来当签发者，伪造一条「每级签名都真实」的 TSA 链。
 *
 * ## 明确**不**做（诚实边界）
 *
 *  - CRL / OCSP 吊销查询（离线复核器不发网络请求；需要吊销结论请由调用方带外提供并自行裁决）；
 *  - 证书策略链（policy mapping / policy constraints）的完整 RFC 5280 处理；
 *  - 名称约束、信任锚自身的 pathLenConstraint（锚由调用方显式固定，风险面由调用方承担）。
 *
 * 所有解析都有上限（证书数 16 / DER 节点由 {@link DerElement} 限制）；不抛裸异常，
 * 失败一律转成 `{ok:false, detail}` 供上层落 `ANCHOR_UNTRUSTED`。
 */
import type { KeyObject } from 'node:crypto';
import { createHash, X509Certificate } from 'node:crypto';
import { DerElement } from './derElement.ts';
import { DerError } from './derError.ts';
import { ErrorMessage } from '../../util/errorMessage.ts';
import type { Rfc3161ChainInput } from "./rfc3161CertificateChain/rfc3161ChainInput.ts";

/** EKU：id-kp-timeStamping（RFC 3161 §2.3）。 */
const EKU_TIME_STAMPING = '1.3.6.1.5.5.7.3.8';

/** X.509 扩展 OID。 */
const OID_KEY_USAGE = '2.5.29.15';
const OID_EXT_KEY_USAGE = '2.5.29.37';
const OID_BASIC_CONSTRAINTS = '2.5.29.19';

/** 证书链最大长度（叶子 + 中间 + 根；超过即拒绝，防构造超长链做 CPU 放大）。 */
const MAX_CHAIN_LENGTH = 16;
export type { Rfc3161ChainInput } from "./rfc3161CertificateChain/rfc3161ChainInput.ts";
export type { Rfc3161ChainVerdict } from "./rfc3161CertificateChain/rfc3161ChainVerdict.ts";

import type { Rfc3161ChainVerdict } from "./rfc3161CertificateChain/rfc3161ChainVerdict.ts";
import type { ParsedCertificate } from "./rfc3161CertificateChain/parsedCertificate.ts";
import type { CertificateExtensions } from "./rfc3161CertificateChain/certificateExtensions.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/** TSA 证书链校验器（纯静态，无状态）。 */
export class Rfc3161CertificateChain {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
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
      return fail(`genTime 无法解析为时刻，证书有效期不可判定`);
    }
    if (input.trustedRoots.length === 0) {
      return fail(`trustedRoots 为空：时间戳链校验必须显式固定信任根（不接受令牌自带自签根）`);
    }
    let leaf: ParsedCertificate;
    let candidates: ParsedCertificate[];
    let roots: ParsedCertificate[];
    try {
      leaf = Rfc3161CertificateChain.parsePem(input.certificatePem, `叶子证书`);
      candidates = input.chainPem.map((pem, index) =>
        Rfc3161CertificateChain.parsePem(pem, `中间证书[${String(index)}]`),
      );
      roots = input.trustedRoots.map((pem, index) =>
        Rfc3161CertificateChain.parsePem(pem, `信任根[${String(index)}]`),
      );
    } catch (error) {
      return fail(
        `证书无法解析：${ErrorMessage.of(error)}`,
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
          `证书链在「${String(current.certificate.subject)}」处断开：找不到可验签的签发者，` +
            `或链未终止于固定信任根`,
        );
      }
      path.push(issuer);
      current = issuer;
    }
    if (root === undefined) {
      return fail(`证书链超过 ${String(MAX_CHAIN_LENGTH)} 层或未终止于信任根`);
    }

    const issuerProblem = Rfc3161CertificateChain.issuerPathProblemOf(path);
    if (issuerProblem !== undefined) {
      return fail(issuerProblem);
    }

    for (const item of path) {
      const notBefore = Date.parse(item.certificate.validFrom);
      const notAfter = Date.parse(item.certificate.validTo);
      // node 的 X509Certificate 恒给 RFC 5280 可解析时刻文本；此守卫只防未来实现漂移。
      /* v8 ignore next 3 */
      if (Number.isNaN(notBefore) || Number.isNaN(notAfter)) {
        return fail(`证书有效期无法解析（subject=${String(item.certificate.subject)}）`);
      }
      if (at.getTime() < notBefore || at.getTime() > notAfter) {
        return fail(
          `证书在 genTime 时刻无效（subject=${String(item.certificate.subject)}，` +
            `validFrom=${String(item.certificate.validFrom)}，validTo=${String(item.certificate.validTo)}）`,
        );
      }
    }

    let extensions: CertificateExtensions;
    try {
      extensions = Rfc3161CertificateChain.extensionsOf(leaf.der);
    } catch (error) {
      return fail(
        `叶子证书扩展无法解析：${ErrorMessage.of(error)}`,
      );
    }
    if (extensions.basicConstraintsCa) {
      return fail(
        `叶子证书是 CA 证书（basicConstraints.cA=true）——RFC 3161 要求时间戳证书非 CA`,
      );
    }
    if (!extensions.extKeyUsage.includes(EKU_TIME_STAMPING)) {
      return fail(
        `叶子证书缺少 id-kp-timeStamping EKU（1.3.6.1.5.5.7.3.8）——不是 TSA 专用证书`,
      );
    }
    if (!extensions.extKeyUsageCritical) {
      return fail(`叶子证书的 EKU 扩展必须标记为 critical（RFC 3161 §2.3）`);
    }
    if (extensions.keyUsage === undefined) {
      return fail(`叶子证书缺少 keyUsage 扩展（RFC 3161 §2.3 要求 digitalSignature / nonRepudiation）`);
    }
    let usage: ReturnType<typeof Rfc3161CertificateChain.keyUsageBits>;
    try {
      usage = Rfc3161CertificateChain.keyUsageBits(extensions.keyUsage);
    } catch (error) {
      // 扩展形态非法（keyUsage 不是 BIT STRING）：与其它证书问题同口径返回 {ok:false}，不抛裸 DerError。
      return fail(`叶子证书 keyUsage 无法解析：${ErrorMessage.of(error)}`);
    }
    if (!usage.digitalSignature && !usage.nonRepudiation) {
      return fail(`叶子证书 keyUsage 未置 digitalSignature / nonRepudiation（不能用于签名时间戳）`);
    }
    if (input.policies !== undefined && input.policies.length > 0) {
      if (policyOid === undefined || !input.policies.includes(policyOid)) {
        return fail(
          `TSTInfo.policy（${String(policyOid ?? `缺失`)}）不在允许名单内（${String(input.policies.join(', '))}）`,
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
    if (pem.trim() === '') throw new AttestError(ErrorCode.VERIFICATION_FAILED, `${String(label)} PEM 为空`);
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
      // node 的 verify() 对「已解析证书 + 已解析公钥」返回布尔值而不抛；保留兜底防实现漂移。
    /* v8 ignore next 3 */
    } catch {
      return false;
    }
  }

  /**
   * 复核「签发者是否有权签发证书」（路径上除叶子与信任锚之外）。
   *
   * 2026-12-12 CR4：Node 的 `X509Certificate.verify()` 只核对签名，不实施 RFC 5280 的 CA 约束；
   * 只验签名时，任何一张被真实中间 CA 签发的普通 TLS 叶子证书都能被当作签发者使用——攻击者
   * 拿自己网站的证书私钥签一张带 timeStamping EKU 的「假 TSA 叶子」，交出的链条每一级签名都
   * 真实可验、都在有效期内，叶子侧判据也全部满足 ⇒ 伪造的时间戳通过链校验。
   * 信任锚按 RFC 5280 §6.1 由调用方显式固定，不再要求 `cA`（自签 TSA 证书可直接钉为锚）。
   * @param path 已构好的证书路径（`[叶子, 中间…, 信任锚]`）。
   * @returns 问题描述；全部合规时 undefined。
   */
  private static issuerPathProblemOf(path: readonly ParsedCertificate[]): string | undefined {
    for (const [index, issuer] of path.slice(1, -1).entries()) {
      // path 下标（0 是叶子）；下级 CA 数 = 下标 − 1。
      const position = index + 1;
      let extensions: CertificateExtensions;
      try {
        extensions = Rfc3161CertificateChain.extensionsOf(issuer.der);
      } catch (error) {
        return `签发者证书扩展无法解析（subject=${String(issuer.certificate.subject)}）：${ErrorMessage.of(error)}`;
      }
      if (!extensions.basicConstraintsCa) {
        return (
          `签发者证书不是 CA（subject=${String(issuer.certificate.subject)}，basicConstraints.cA 缺失或为 false）——` +
          `非 CA 证书不得签发证书`
        );
      }
      if (extensions.keyUsage !== undefined) {
        let usage: ReturnType<typeof Rfc3161CertificateChain.keyUsageBits>;
        try {
          usage = Rfc3161CertificateChain.keyUsageBits(extensions.keyUsage);
        } catch (error) {
          return `签发者证书 keyUsage 无法解析（subject=${String(issuer.certificate.subject)}）：${ErrorMessage.of(error)}`;
        }
        if (!usage.keyCertSign) {
          return `签发者证书 keyUsage 未置 keyCertSign（subject=${String(issuer.certificate.subject)}）——不能签发证书`;
        }
      }
      const pathLen = extensions.basicConstraintsPathLen;
      if (pathLen !== undefined && position - 1 > pathLen) {
        return (
          `证书链超出 pathLenConstraint（subject=${String(issuer.certificate.subject)}，` +
          `允许 ${String(pathLen)} 个下级 CA，实际 ${String(position - 1)} 个）`
        );
      }
    }
    return undefined;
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
        basicConstraintsPathLen: undefined,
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
    let basicConstraintsPathLen: number | undefined = undefined;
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
        const constraints = Rfc3161CertificateChain.basicConstraintsOf(value);
        basicConstraintsCa = constraints.ca;
        basicConstraintsPathLen = constraints.pathLen;
      }
    }
    return { extKeyUsage, extKeyUsageCritical, keyUsage, basicConstraintsCa, basicConstraintsPathLen };
  }

  /**
   * 解析 basicConstraints 的 cA 位与 pathLenConstraint。
   *
   * `BasicConstraints ::= SEQUENCE { cA BOOLEAN DEFAULT FALSE, pathLenConstraint INTEGER OPTIONAL }`
   * （RFC 5280 §4.2.1.9）。为什么不直接用 `X509Certificate.ca`：Node/OpenSSL 对
   * **非自签** CA 证书的 `ca` 判定口径不稳定（实测同一份合规 CA 证书返回 false），
   * 而「叶子不得是 CA」与「签发者必须是 CA」都是硬要求，不能依赖不可靠的 getter。
   * @param value 扩展值（DER）。
   * @returns cA 位与 pathLenConstraint（未声明/非法时为 undefined）。
   * @throws DerError 结构畸形时抛出。
   */
  private static basicConstraintsOf(value: Buffer): {
    readonly ca: boolean;
    readonly pathLen: number | undefined;
  } {
    const sequence = DerElement.parseSingle(value, 'BasicConstraints');
    DerElement.expect(sequence, 0x30, 'BasicConstraints');
    let cursor = 0;
    let ca = false;
    const first = sequence.children[0];
    if (first !== undefined && first.tag === 0x01) {
      ca = first.content.length > 0 && first.content[0] !== 0x00;
      cursor = 1;
    }
    const pathLenElement = sequence.children[cursor];
    if (pathLenElement === undefined) return { ca, pathLen: undefined };
    // pathLenConstraint ::= INTEGER (0..MAX)：负数/超长编码一律视为非法。
    DerElement.expect(pathLenElement, 0x02, 'BasicConstraints.pathLenConstraint');
    if (pathLenElement.content.length === 0 || pathLenElement.content.length > 4) {
      throw new DerError('pathLenConstraint 编码非法（应为 1–4 字节非负整数）');
    }
    let pathLen = 0;
    for (const byte of pathLenElement.content) pathLen = pathLen * 256 + byte;
    return { ca, pathLen };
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
    readonly keyCertSign: boolean;
  } {
    const element = DerElement.parseSingle(bitString, 'KeyUsage');
    DerElement.expect(element, 0x03, 'KeyUsage');
    if (element.content.length < 2) throw new DerError(`KeyUsage 内容不足（至少 2 字节）`);
    const bits = element.content[1]!;
    return {
      digitalSignature: (bits & 0x80) !== 0,
      nonRepudiation: (bits & 0x40) !== 0,
      // RFC 5280 §4.2.1.3：bit 5 = keyCertSign（「签发证书」授权）。
      keyCertSign: (bits & 0x04) !== 0,
    };
  }

  /**
   * 公钥指纹（SPKI DER 的 SHA-256，冒号大写十六进制）。
   * @param key 公钥。
   * @returns 指纹文本。
   */
  private static spkiFingerprint(key: KeyObject): string {
    const bytes = key.export({ type: 'spki', format: 'der' });
    const hex = createHash('sha256').update(bytes).digest('hex').toUpperCase();
    const pairs: string[] = [];
    for (let index = 0; index < hex.length; index += 2) pairs.push(hex.slice(index, index + 2));
    return pairs.join(':');
  }
}
