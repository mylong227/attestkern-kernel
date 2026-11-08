/**
 * RFC 3161 时间戳令牌（TimeStampToken）**真实验证器**——不做 base64 子串包含。
 *
 * ## 验证链（全部离线、零出网）
 *
 * ```text
 * token(base64) → TimeStampResp ::= SEQUENCE { status PKIStatusInfo, timeStampToken OPTIONAL }
 *   → PKIStatusInfo.status（0/1 才可能授予令牌）
 *   → TimeStampToken = CMS ContentInfo(id-signedData) → SignedData
 *       → encapContentInfo(id-ct-TSTInfo) → eContent = TSTInfo DER
 *           → messageImprint { hashAlgorithm, hashedMessage }
 *           → 用**令牌自己声明的摘要算法**重算调用方 payload 的摘要并逐字节比较
 *       → signerInfos（恰 1 条 SignerInfo）
 *           → 有 signedAttrs：签名覆盖 DER SET OF signedAttrs，且 messageDigest == hash(eContent)
 *           → 无 signedAttrs：签名覆盖 eContent 原始字节
 *           → 用调用方提供的信任输入（SPKI 或证书）验证 CMS 签名
 * ```
 *
 * ## 诚实语义（fail-closed）
 *
 *  - 畸形 → `malformed` + `ANCHOR_MALFORMED`（**绝不**因为 token 字节里碰巧包含载荷哈希就放行）；
 *  - 摘要不符 → `imprint-mismatch` + `ANCHOR_IMPRINT_MISMATCH`；
 *  - 摘要/签名算法不认识 → `unsupported` + `ANCHOR_UNSUPPORTED_HASH`；
 *  - 没给信任输入 → `untrusted`（`signatureChecked:false`，**绝不** `verified`）；
 *  - 给了信任输入但签名不符 → `signature-invalid` + `ANCHOR_SIGNATURE_INVALID`；
 *  - 只有 imprint 匹配 + 签名在给定信任输入下验证通过，才返回 `verified`。
 *
 * ## 证书链（2026-11-08 起）
 *
 * `trust.kind === 'chain'` 时先经 {@link Rfc3161CertificateChain} 校验：信任根显式固定、
 * 逐级签名、genTime 时刻有效期、叶子 EKU `id-kp-timeStamping`（critical）、keyUsage、
 * 可选 TSA policy 名单。链不通过 ⇒ `untrusted`（`chainChecked:true / chainTrusted:false`），
 * 不会降级成「只验签名」。`spki` / `certificate` 两种单证书输入保持原语义（不做链校验，
 * 由调用方自行固定钥匙——适合自建 TSA 与测试）。
 *
 * ## 明确**不**验证（见 docs/RECEIPTS.md §3）
 *
 *  - CRL / OCSP 吊销查询（离线复核器不出网）；
 *  - 完整 RFC 5280 证书策略链 / 名称约束；
 *  - nonce 回验（令牌本身不携带调用方 nonce）。
 *
 * 所有解析都有深度/节点/字节上限；`verify` 不向外抛裸异常，畸形输入一律转成结构化问题。
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { Rfc3161TrustResolver, type TrustMaterial } from './rfc3161TrustResolver.ts';
import type {
  AnchorVerificationStatus,
  ReceiptProblemCode,
} from '../../../contracts/ports/receipts/auditPack.ts';
import { ErrorMessage } from '../../util/errorMessage.ts';
import {
  Rfc3161CertificateChain,
  type Rfc3161ChainInput,
} from './rfc3161CertificateChain.ts';
import {
  Rfc3161TokenParser,
  type ParsedSignedData,
  type ParsedTstInfo,
} from './rfc3161TokenParser.ts';
import {
  Rfc3161Revocation,
  type Rfc3161RevocationEvidence,
} from './rfc3161Revocation.ts';
import {
  Rfc3161Oids,
  type Rfc3161HashAlgorithm,
} from './rfc3161Oids.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';

/** 验证结论状态（`none` 由审计包层表示「没有锚」，验证器本身不返回）。 */
export type Rfc3161VerdictStatus = Exclude<AnchorVerificationStatus, 'none'>;

/** 验证器问题码（与审计包问题码同一套机读口径）。 */
export type Rfc3161ProblemCode = Extract<
  ReceiptProblemCode,
  | 'ANCHOR_MALFORMED'
  | 'ANCHOR_IMPRINT_MISMATCH'
  | 'ANCHOR_SIGNATURE_INVALID'
  | 'ANCHOR_UNTRUSTED'
  | 'ANCHOR_UNSUPPORTED_HASH'
  | 'ANCHOR_NONCE_MISMATCH'
  | 'ANCHOR_TIME_INVALID'
  | 'ANCHOR_REVOKED'
>;

/** 结构化验证问题（fail-closed 的可机读原因）。 */
export interface Rfc3161Problem {
  /** 问题码（ANCHOR_*）。 */
  readonly code: Rfc3161ProblemCode;
  /** 人类可读细节（带结构名/算法/OID，便于定位伪造点）。 */
  readonly detail: string;
}

/**
 * TSA 信任输入：由**复核方**带外提供，令牌/签发方无权指定。
 *
 * - `spki`：PEM 公钥（自建 TSA、测试或公钥固定场景）；
 * - `certificate`：PEM 证书（用其 `publicKey` 验签；本复核器不校验证书链/有效期）；
 * - `chain`：叶子证书 + 中间链 + **显式固定的信任根**。该形态会执行完整链校验
 *   （签名链 / genTime 时刻有效期 / TSA EKU / keyUsage / 可选 policy 名单），
 *   详见 {@link Rfc3161CertificateChain}。
 */
export type Rfc3161TrustInput =
  | { readonly kind: 'spki'; readonly publicKeyPem: string }
  | { readonly kind: 'certificate'; readonly certificatePem: string }
  | ({ readonly kind: 'chain' } & Rfc3161ChainInput);

/** 验证选项。 */
export interface Rfc3161VerifyOptions {
  /** TSA 信任输入；缺省 ⇒ 结论只能是 `untrusted`（绝不 `verified`）。 */
  readonly trust?: Rfc3161TrustInput | undefined;
  /**
   * 调用方期望的 TSA nonce（十六进制或十进制字符串）。
   *
   * 给了就**必须**匹配：令牌缺 nonce 或值不等 ⇒ `ANCHOR_NONCE_MISMATCH` + `untrusted`。
   * 未给时不检查（旧令牌兼容）。
   */
  readonly expectedNonce?: string | undefined;
  /** 复核基准时刻（缺省 `new Date()`）；用于 genTime 未来/年龄窗口。 */
  readonly now?: Date | undefined;
  /** 允许的最大令牌年龄（毫秒）；超过 ⇒ `ANCHOR_TIME_INVALID`。缺省不检查。 */
  readonly maxAgeMs?: number | undefined;
  /** 允许的未来时钟偏移（毫秒，缺省 5 分钟）；genTime 超过 `now + skew` ⇒ `ANCHOR_TIME_INVALID`。 */
  readonly maxFutureSkewMs?: number | undefined;
  /** 可选离线吊销证据（CRL/OCSP）；给出即必须验证，不能证明未吊销 ⇒ `untrusted`。 */
  readonly revocation?: Rfc3161RevocationEvidence | undefined;
  /** 吊销证据的签发者证书 PEM（`trust.kind:'certificate'` 时用于验 CRL/OCSP 签名）。 */
  readonly revocationIssuerPem?: string | undefined;
}

/** 单次验证结论。 */
export interface Rfc3161Verdict {
  /** 结论状态（fail-closed：只有全链通过才是 `verified`）。 */
  readonly status: Rfc3161VerdictStatus;
  /** PKIStatusInfo.status 名称（granted/grantedWithMods/rejection/…）。 */
  readonly statusName: string;
  /** TSTInfo.messageImprint 是否等于调用方 payload 的摘要（真实重算，不是字节包含）。 */
  readonly imprintMatched: boolean;
  /** 是否**执行过**签名验证（没给信任输入恒 false）。 */
  readonly signatureChecked: boolean;
  /** 签名验证是否通过（`signatureChecked` 为 true 时才有意义）。 */
  readonly signatureVerified: boolean;
  /** 是否**执行过**证书链校验（只有 `trust.kind === 'chain'` 时为 true）。 */
  readonly chainChecked: boolean;
  /** 证书链是否可信（链、有效期、EKU、keyUsage、policy 全过）。 */
  readonly chainTrusted: boolean;
  /** 签名者指纹（SPKI DER 的 SHA-256，冒号大写十六进制；有信任输入时给出）。 */
  readonly signerFingerprint?: string | undefined;
  /** 令牌声明的 genTime（原始 UTC GeneralizedTime 文本；未解析到则缺省）。 */
  readonly genTime?: string | undefined;
  /** 令牌 TSTInfo.nonce（规范化十六进制；未携带时缺省）。 */
  readonly nonce?: string | undefined;
  /** 是否执行过 nonce 比对（调用方给了 expectedNonce 才为 true）。 */
  readonly nonceChecked: boolean;
  /** nonce 是否匹配（`nonceChecked:false` 时无意义，按 false 报）。 */
  readonly nonceMatched: boolean;
  /** genTime 相对复核时刻的年龄（毫秒；可能为负=未来；未解析到 genTime 时缺省）。 */
  readonly genTimeAgeMs?: number | undefined;
  /** genTime 的声明精度（毫秒；整秒=1000，毫秒=1；未解析到则缺省）。 */
  readonly genTimePrecisionMs?: number | undefined;
  /** 是否执行过吊销检查（调用方提供 revocation 才为 true）。 */
  readonly revocationChecked: boolean;
  /** 是否判定已吊销（`revocationChecked:false` 时按 false 报）。 */
  readonly revoked: boolean;
  /** messageImprint 声明的摘要算法 OID（解析到时给出）。 */
  readonly hashAlgorithmOid?: string | undefined;
  /** 结构化问题（`verified` 时为空）。 */
  readonly problems: readonly Rfc3161Problem[];
}

/** 签名阶段产出的事实（吊销/最终结论复用）。 */
interface SignatureFacts {
  readonly material: TrustMaterial;
  readonly chainFacts: { readonly chainChecked?: boolean; readonly chainTrusted?: boolean };
  readonly leafCertificatePem: string | undefined;
  readonly issuerCertificatePem: string | undefined;
}

/** 结论草稿（构造公开 verdict 前的内部形态，便于统一处理可选字段）。 */
interface VerdictDraft {
  readonly status: Rfc3161VerdictStatus;
  readonly statusName: string;
  readonly imprintMatched: boolean;
  readonly signatureChecked: boolean;
  readonly signatureVerified: boolean;
  /** 链校验事实（缺省 false；只有链形态会置位）。 */
  readonly chainChecked?: boolean;
  readonly chainTrusted?: boolean;
  readonly genTime: string | undefined;
  readonly signerFingerprint: string | undefined;
  readonly hashAlgorithmOid: string | undefined;
  readonly nonce?: string | undefined;
  readonly nonceChecked?: boolean | undefined;
  readonly nonceMatched?: boolean | undefined;
  readonly genTimeAgeMs?: number | undefined;
  readonly genTimePrecisionMs?: number | undefined;
  readonly revocationChecked?: boolean | undefined;
  readonly revoked?: boolean | undefined;
  readonly problems: readonly Rfc3161Problem[];
}

/** 已解析的令牌事实（各阶段共享，不含最终 status/flags）。 */
interface VerdictBase {
  readonly statusName: string;
  readonly genTime: string;
  readonly hashAlgorithmOid: string;
  readonly nonce: string | undefined;
  readonly nonceChecked: boolean;
  readonly nonceMatched: boolean;
  readonly genTimeAgeMs: number;
  readonly genTimePrecisionMs: number;
}

/** RFC 3161 时间戳令牌验证器（纯静态：无状态、可重复调用）。 */
export class Rfc3161Verifier {

  private constructor() {}

  /**
   * 验证一个 RFC 3161 时间戳令牌是否**真实覆盖**给定 payload。
   *
   * @param tokenBase64 令牌 base64（TimeStampResp 原始字节）。
   * @param payload 被锚定的原始载荷字节（本函数按令牌声明的摘要算法重算摘要）。
   * @param options 可选 TSA 信任输入；缺省时最多只能得到 `untrusted`。
   * @returns 结构化结论（畸形/不符/未信任都如实返回，不抛裸异常）。
   */
  public static verify(
    tokenBase64: string,
    payload: Buffer,
    options: Rfc3161VerifyOptions = {},
  ): Rfc3161Verdict {
    try {
      if (!Buffer.isBuffer(payload)) {
        return Rfc3161Verifier.malformed(
          'unknown',
          KernelTexts.get('rfc3161Verifier.verify.result.1'),
        );
      }
      const tokenBytes = Rfc3161TokenParser.decodeToken(tokenBase64);
      const response = Rfc3161TokenParser.parseResponse(tokenBytes);
      if (response.status !== 0 && response.status !== 1) {
        return Rfc3161Verifier.malformed(
          response.statusName,
          KernelTexts.get('rfc3161Verifier.verify.result.2', { arg0: String(response.statusName), arg1: String(response.status) }),
        );
      }
      const token = response.token;
      if (token === undefined) {
        return Rfc3161Verifier.malformed(
          response.statusName,
          KernelTexts.get('rfc3161Verifier.verify.result.3'),
        );
      }
      const signedData = Rfc3161TokenParser.parseSignedData(token);
      const tstInfo = Rfc3161TokenParser.parseTstInfo(signedData.eContent);
      const now = options.now ?? new Date();
      const genTimeAgeMs = now.getTime() - Rfc3161Verifier.instantOf(tstInfo.genTime).getTime();
      const expectedNonce =
        options.expectedNonce === undefined
          ? undefined
          : Rfc3161Verifier.expectedNonceOf(options.expectedNonce);
      const nonceChecked = options.expectedNonce !== undefined;
      const nonceMatched =
        nonceChecked && expectedNonce !== undefined && tstInfo.nonce === expectedNonce;
      const base = {
        statusName: response.statusName,
        genTime: tstInfo.genTime,
        hashAlgorithmOid: tstInfo.hashAlgorithmOid,
        nonce: tstInfo.nonce,
        nonceChecked,
        nonceMatched,
        genTimeAgeMs,
        genTimePrecisionMs: tstInfo.genTimePrecisionMs,
      };
      const nonceVerdict = Rfc3161Verifier.checkNonce(base, tstInfo, options);
      if (nonceVerdict !== undefined) return nonceVerdict;
      const timeVerdict = Rfc3161Verifier.checkTime(base, options);
      if (timeVerdict !== undefined) return timeVerdict;
      const imprint = Rfc3161Verifier.checkImprint({
        base,
        tstInfo,
        payload,
      });
      if (!('hashAlgorithm' in imprint)) return imprint;
      const trustAndSignature = Rfc3161Verifier.checkTrustAndSignature({
        base,
        signedData,
        tstInfo,
        statusName: response.statusName,
        options,
      });
      if (!('facts' in trustAndSignature)) return trustAndSignature;
      const facts = trustAndSignature.facts;
      const revocation = Rfc3161Verifier.checkRevocation({ base, options, tstInfo, facts });
      if (!('passed' in revocation)) return revocation;
      return Rfc3161Verifier.draftOf({
        ...base,
        status: 'verified',
        imprintMatched: true,
        signatureChecked: true,
        signatureVerified: true,
        ...facts.chainFacts,
        signerFingerprint: facts.material.fingerprint,
        revocationChecked: revocation.revocationChecked,
        revoked: false,
        problems: [],
      });
    } catch (error) {
      return Rfc3161Verifier.malformed(
        'unknown',
        KernelTexts.get('rfc3161Verifier.verify.result.5', { arg0: String(ErrorMessage.of(error)) }),
      );
    }
  }

  /**
   * 阶段三：摘要算法支持性 + messageImprint 比对。
   * @param input 解析事实与载荷。
   * @returns 失败结论或摘要算法。
   */
  private static checkImprint(input: {
    readonly base: VerdictBase;
    readonly tstInfo: ParsedTstInfo;
    readonly payload: Buffer;
  }): Rfc3161Verdict | { readonly hashAlgorithm: Rfc3161HashAlgorithm } {
    const { base, tstInfo, payload } = input;
    const hashAlgorithm = Rfc3161Oids.hashOf(tstInfo.hashAlgorithmOid);
    if (hashAlgorithm === undefined) {
      return Rfc3161Verifier.draftOf({
        ...base,
        status: 'unsupported',
        imprintMatched: false,
        signatureChecked: false,
        signatureVerified: false,
        signerFingerprint: undefined,
        problems: [
          {
            code: 'ANCHOR_UNSUPPORTED_HASH',
            detail:
              KernelTexts.get('rfc3161Verifier.verify.detail.7', { arg0: String(tstInfo.hashAlgorithmOid) }) +
              KernelTexts.get('rfc3161Verifier.verify.detail.8'),
          },
        ],
      });
    }
    const imprintMatched = Rfc3161Verifier.imprintOf(hashAlgorithm, payload, tstInfo);
    if (!imprintMatched) {
      return Rfc3161Verifier.draftOf({
        ...base,
        status: 'imprint-mismatch',
        imprintMatched: false,
        signatureChecked: false,
        signatureVerified: false,
        signerFingerprint: undefined,
        problems: [
          {
            code: 'ANCHOR_IMPRINT_MISMATCH',
            detail:
              KernelTexts.get('rfc3161Verifier.verify.detail.9', { arg0: String(hashAlgorithm.hash) }) +
              KernelTexts.get('rfc3161Verifier.verify.detail.10'),
          },
        ],
      });
    }

    return { hashAlgorithm };
  }

  /**
   * 阶段四：信任根/证书链 + 签名验证。
   * @param input 解析事实、TSA 状态名与调用方选项。
   * @returns 失败结论或可供吊销/最终结论使用的签名事实。
   */
  private static checkTrustAndSignature(input: {
    readonly base: VerdictBase;
    readonly signedData: ParsedSignedData;
    readonly tstInfo: ParsedTstInfo;
    readonly statusName: string;
    readonly options: Rfc3161VerifyOptions;
  }): Rfc3161Verdict | { readonly facts: SignatureFacts } {
    const { base, signedData, tstInfo, statusName, options } = input;
    const digestAlgorithm = Rfc3161Oids.hashOf(signedData.signerInfo.digestAlgorithmOid);
    const signatureAlgorithm = Rfc3161Oids.signatureOf(
      signedData.signerInfo.signatureAlgorithmOid,
    );
    if (digestAlgorithm === undefined || signatureAlgorithm === undefined) {
      return Rfc3161Verifier.draftOf({
        ...base,
        status: 'unsupported',
        imprintMatched: true,
        signatureChecked: false,
        signatureVerified: false,
        signerFingerprint: undefined,
        problems: [
          {
            code: 'ANCHOR_UNSUPPORTED_HASH',
            detail:
              KernelTexts.get('rfc3161Verifier.verify.detail.11', { arg0: String(signedData.signerInfo.digestAlgorithmOid) }) +
              KernelTexts.get('rfc3161Verifier.verify.detail.12', { arg0: String(signedData.signerInfo.signatureAlgorithmOid) }),
          },
        ],
      });
    }
    if (digestAlgorithm.hash !== signatureAlgorithm.hash) {
      return Rfc3161Verifier.malformed(
        statusName,
        KernelTexts.get('rfc3161Verifier.verify.result.4', { arg0: String(digestAlgorithm.hash), arg1: String(signatureAlgorithm.hash) }),
      );
    }
    const trust = options.trust;
    if (trust === undefined) {
      return Rfc3161Verifier.draftOf({
        ...base,
        status: 'untrusted',
        imprintMatched: true,
        signatureChecked: false,
        signatureVerified: false,
        signerFingerprint: undefined,
        problems: [
          {
            code: 'ANCHOR_UNTRUSTED',
            detail:
              KernelTexts.get('rfc3161Verifier.verify.detail.13') +
              KernelTexts.get('rfc3161Verifier.verify.detail.14'),
          },
        ],
      });
    }
    let material: TrustMaterial;
    let chainChecked = false;
    let leafCertificatePem: string | undefined;
    let issuerCertificatePem: string | undefined;
    if (trust.kind === 'chain') {
      chainChecked = true;
      const chain = Rfc3161CertificateChain.validate(
        trust,
        Rfc3161Verifier.instantOf(tstInfo.genTime),
        tstInfo.policyOid,
      );
      if (!chain.ok || chain.leafKey === undefined || chain.leafFingerprint === undefined) {
        return Rfc3161Verifier.draftOf({
          ...base,
          status: 'untrusted',
          imprintMatched: true,
          signatureChecked: false,
          signatureVerified: false,
          chainChecked: true,
          chainTrusted: false,
          signerFingerprint: undefined,
          problems: [
            {
              code: 'ANCHOR_UNTRUSTED',
              detail: KernelTexts.get('rfc3161Verifier.verify.detail.15', { arg0: String(chain.detail ?? KernelTexts.get('rfc3161Verifier.verify.text.1')) }),
            },
          ],
        });
      }
      material = { key: chain.leafKey, fingerprint: chain.leafFingerprint };
      leafCertificatePem = chain.leafCertificatePem;
      issuerCertificatePem = chain.issuerCertificatePem ?? options.revocationIssuerPem;
    } else {
      try {
        material = Rfc3161TrustResolver.resolveTrust(trust);
        if (trust.kind === 'certificate') {
          leafCertificatePem = trust.certificatePem;
          issuerCertificatePem = options.revocationIssuerPem ?? trust.certificatePem;
        }
      } catch (error) {
        return Rfc3161Verifier.draftOf({
          ...base,
          status: 'untrusted',
          imprintMatched: true,
          signatureChecked: false,
          signatureVerified: false,
          signerFingerprint: undefined,
          problems: [
            {
              code: 'ANCHOR_UNTRUSTED',
              detail: KernelTexts.get('rfc3161Verifier.verify.detail.16', { arg0: String(ErrorMessage.of(error)) }),
            },
          ],
        });
      }
    }
    const chainFacts = chainChecked ? { chainChecked: true, chainTrusted: true } : {};
    const attrsVerdict = Rfc3161Verifier.checkSignedAttrs({
      base,
      signedData,
      digestAlgorithm,
      material,
      chainFacts,
    });
    if (attrsVerdict !== undefined) return attrsVerdict;
    const signedBytes =
      signedData.signerInfo.signedAttrs !== undefined
        ? Rfc3161TokenParser.signedAttrsBytes(signedData.signerInfo.signedAttrs)
        : signedData.eContent;
    const signatureVerified = Rfc3161TrustResolver.verifySignature(
      signatureAlgorithm,
      signedBytes,
      material.key,
      signedData.signerInfo.signature,
    );
    if (!signatureVerified) {
      return Rfc3161Verifier.signatureInvalid(base, material, chainFacts, {
        code: 'ANCHOR_SIGNATURE_INVALID',
        detail:
          KernelTexts.get('rfc3161Verifier.verify.detail.20', { arg0: String(signatureAlgorithm.scheme), arg1: String(signatureAlgorithm.hash) }) +
          KernelTexts.get('rfc3161Verifier.verify.detail.21'),
      });
    }

    return {
      facts: {
        material,
        chainFacts,
        leafCertificatePem,
        issuerCertificatePem,
      },
    };
  }

  /**
   * 阶段四（b）：signedAttrs 的 messageDigest 与 eContent 摘要比对。
   *
   * @param input 解析事实、摘要算法、信任材料与链事实。
   * @returns 失败结论；无 signedAttrs 或校验通过返回 undefined。
   */
  private static checkSignedAttrs(input: {
    readonly base: VerdictBase;
    readonly signedData: ParsedSignedData;
    readonly digestAlgorithm: Rfc3161HashAlgorithm;
    readonly material: TrustMaterial;
    readonly chainFacts: { readonly chainChecked?: boolean; readonly chainTrusted?: boolean };
  }): Rfc3161Verdict | undefined {
    const { base, signedData, digestAlgorithm, material, chainFacts } = input;
    if (signedData.signerInfo.signedAttrs === undefined) return undefined;
    const contentDigest = createHash(digestAlgorithm.hash).update(signedData.eContent).digest();
    let messageDigest: Buffer;
    try {
      messageDigest = Rfc3161TokenParser.messageDigestOf(signedData.signerInfo.signedAttrs);
    } catch (error) {
      return Rfc3161Verifier.signatureInvalid(base, material, chainFacts, {
        code: 'ANCHOR_SIGNATURE_INVALID',
        detail: KernelTexts.get('rfc3161Verifier.verify.detail.17', {
          arg0: String(ErrorMessage.of(error)),
        }),
      });
    }
    if (!contentDigest.equals(messageDigest)) {
      return Rfc3161Verifier.signatureInvalid(base, material, chainFacts, {
        code: 'ANCHOR_SIGNATURE_INVALID',
        detail:
          KernelTexts.get('rfc3161Verifier.verify.detail.18') +
          KernelTexts.get('rfc3161Verifier.verify.detail.19'),
      });
    }
    return undefined;
  }

  /**
   * 阶段五：可选吊销证据（CRL/OCSP）。
   * @param input 签名事实与调用方选项。
   * @returns 失败结论或吊销检查事实。
   */
  private static checkRevocation(input: {
    readonly base: VerdictBase;
    readonly options: Rfc3161VerifyOptions;
    readonly tstInfo: ParsedTstInfo;
    readonly facts: SignatureFacts;
  }): Rfc3161Verdict | { readonly passed: true; readonly revocationChecked: boolean } {
    const { base, options, tstInfo, facts } = input;
    const { material, chainFacts, leafCertificatePem, issuerCertificatePem } = facts;
    let revocationChecked = false;
    if (options.revocation !== undefined) {
      revocationChecked = true;
      if (leafCertificatePem === undefined) {
        return Rfc3161Verifier.draftOf({
          ...base,
          status: 'untrusted',
          imprintMatched: true,
          signatureChecked: true,
          signatureVerified: true,
          ...chainFacts,
          signerFingerprint: material.fingerprint,
          revocationChecked: true,
          revoked: false,
          problems: [
            {
              code: 'ANCHOR_UNTRUSTED',
              detail: KernelTexts.get('rfc3161Verifier.verify.detail.22'),
            },
          ],
        });
      }
      const revocation = Rfc3161Revocation.check(options.revocation, {
        leafCertificatePem,
        ...(issuerCertificatePem !== undefined
          ? { issuerCertificatePem }
          : {}),
        genTime: Rfc3161Verifier.instantOf(tstInfo.genTime),
      });
      if (!revocation.checked) {
        return Rfc3161Verifier.draftOf({
          ...base,
          status: 'untrusted',
          imprintMatched: true,
          signatureChecked: true,
          signatureVerified: true,
          ...chainFacts,
          signerFingerprint: material.fingerprint,
          revocationChecked: true,
          revoked: false,
          problems: [
            {
              code: 'ANCHOR_UNTRUSTED',
              detail: KernelTexts.get('rfc3161Verifier.verify.detail.23', { arg0: String(revocation.detail ?? KernelTexts.get('rfc3161Verifier.verify.text.2')) }),
            },
          ],
        });
      }
      if (revocation.revoked) {
        return Rfc3161Verifier.draftOf({
          ...base,
          status: 'untrusted',
          imprintMatched: true,
          signatureChecked: true,
          signatureVerified: true,
          ...chainFacts,
          signerFingerprint: material.fingerprint,
          revocationChecked: true,
          revoked: true,
          problems: [
            {
              code: 'ANCHOR_REVOKED',
              detail: KernelTexts.get('rfc3161Verifier.verify.detail.24', { arg0: String(revocation.detail ?? KernelTexts.get('rfc3161Verifier.verify.text.3')) }),
            },
          ],
        });
      }
    }

    return { passed: true, revocationChecked };
  }

  /**
   * 阶段一：nonce 核对（调用方给了 expectedNonce 才检查）。
   *
   * @param base 已解析的令牌事实。
   * @param tstInfo 已解析的 TSTInfo。
   * @param options 调用方选项。
   * @returns 不通过时的结论；通过返回 undefined。
   */
  private static checkNonce(
    base: VerdictBase,
    tstInfo: ParsedTstInfo,
    options: Rfc3161VerifyOptions,
  ): Rfc3161Verdict | undefined {
    if (!base.nonceChecked) return undefined;
    const expectedNonce =
      options.expectedNonce === undefined
        ? undefined
        : Rfc3161Verifier.expectedNonceOf(options.expectedNonce);
    const reject = (detail: string): Rfc3161Verdict =>
      Rfc3161Verifier.draftOf({
        ...base,
        status: 'untrusted',
        imprintMatched: false,
        signatureChecked: false,
        signatureVerified: false,
        signerFingerprint: undefined,
        problems: [{ code: 'ANCHOR_NONCE_MISMATCH', detail }],
      });
    if (expectedNonce === undefined) {
      return reject(
        KernelTexts.get('rfc3161Verifier.verify.detail.1', { arg0: String(options.expectedNonce) }),
      );
    }
    if (tstInfo.nonce === undefined) {
      return reject(KernelTexts.get('rfc3161Verifier.verify.detail.2'));
    }
    if (!base.nonceMatched) {
      return reject(
        KernelTexts.get('rfc3161Verifier.verify.detail.1_2', {
          arg0: String(tstInfo.nonce),
          arg1: String(expectedNonce),
        }),
      );
    }
    return undefined;
  }

  /**
   * 阶段二：genTime 时间窗（未来偏移 / 最大年龄）。
   *
   * @param base 已解析的令牌事实。
   * @param options 调用方选项。
   * @returns 不通过时的结论；通过返回 undefined。
   */
  private static checkTime(
    base: VerdictBase,
    options: Rfc3161VerifyOptions,
  ): Rfc3161Verdict | undefined {
    const maxFutureSkewMs = options.maxFutureSkewMs ?? 300_000;
    const reject = (detail: string, code: 'ANCHOR_TIME_INVALID'): Rfc3161Verdict =>
      Rfc3161Verifier.draftOf({
        ...base,
        status: 'untrusted',
        imprintMatched: false,
        signatureChecked: false,
        signatureVerified: false,
        signerFingerprint: undefined,
        problems: [{ code, detail }],
      });
    if (base.genTimeAgeMs < -maxFutureSkewMs) {
      return reject(
        KernelTexts.get('rfc3161Verifier.verify.detail.3', {
          arg0: String(-base.genTimeAgeMs),
          arg1: String(maxFutureSkewMs),
        }) + KernelTexts.get('rfc3161Verifier.verify.detail.4'),
        'ANCHOR_TIME_INVALID',
      );
    }
    if (options.maxAgeMs !== undefined && base.genTimeAgeMs > options.maxAgeMs) {
      return reject(
        KernelTexts.get('rfc3161Verifier.verify.detail.5', {
          arg0: String(base.genTimeAgeMs),
          arg1: String(options.maxAgeMs),
        }) + KernelTexts.get('rfc3161Verifier.verify.detail.6'),
        'ANCHOR_TIME_INVALID',
      );
    }
    return undefined;
  }

  /**
   * 重算载荷摘要并与 TSTInfo.messageImprint 做定长比较。
   * @param algorithm 令牌声明的摘要算法。
   * @param payload 原始载荷字节。
   * @param tstInfo 已解析的 TSTInfo。
   * @returns 是否逐字节相等。
   */
  private static imprintOf(
    algorithm: Rfc3161HashAlgorithm,
    payload: Buffer,
    tstInfo: ParsedTstInfo,
  ): boolean {
    const expected = createHash(algorithm.hash).update(payload).digest();
    if (expected.length !== tstInfo.hashedMessage.length) return false;
    return timingSafeEqual(expected, tstInfo.hashedMessage);
  }

  /**
   * 规范化调用方给出的 nonce（支持十进制或十六进制）。
   * @param value 期望 nonce。
   * @returns 十六进制；非法时 undefined。
   */
  private static expectedNonceOf(value: string): string | undefined {
    const trimmed = value.trim();
    if (/^\d+$/u.test(trimmed)) {
      try {
        return BigInt(trimmed).toString(16);
      } catch {
        return undefined;
      }
    }
    if (/^[0-9a-fA-F]+$/u.test(trimmed)) {
      return trimmed.toLowerCase().replace(/^0+/u, '') || '0';
    }
    return undefined;
  }

  /**
   * 构造 `signature-invalid` 结论（签名已检查但未通过）。
   * @param base 已解析出的 statusName/genTime/hashAlgorithmOid。
   * @param material 信任材料（给出签名者指纹）。
   * @param problem 具体问题。
   * @returns 结论。
   */
  private static signatureInvalid(
    base: {
      readonly statusName: string;
      readonly genTime: string;
      readonly hashAlgorithmOid: string;
      readonly nonce?: string | undefined;
      readonly nonceChecked?: boolean | undefined;
      readonly nonceMatched?: boolean | undefined;
      readonly genTimeAgeMs?: number | undefined;
      readonly genTimePrecisionMs?: number | undefined;
    },
    material: TrustMaterial,
    chainFacts: { readonly chainChecked?: boolean; readonly chainTrusted?: boolean },
    problem: Rfc3161Problem,
  ): Rfc3161Verdict {
    return Rfc3161Verifier.draftOf({
      ...base,
      status: 'signature-invalid',
      imprintMatched: true,
      signatureChecked: true,
      signatureVerified: false,
      ...chainFacts,
      signerFingerprint: material.fingerprint,
      problems: [problem],
    });
  }

  /**
   * 把 TSTInfo.genTime 的 GeneralizedTime 文本解析成时刻（UTC）。
   *
   * 证书有效期按**时间戳声明时刻**判定，而不是复核时刻——否则一份 2030 年签发的令牌
   * 只要 2026 年复核时 TSA 证书还没生效就会被误判无效。
   * @param genTime GeneralizedTime 原文（`YYYYMMDDHHMMSS[.fff]Z`）。
   * @returns 时刻（畸形返回 Invalid Date，由调用方 fail-closed）。
   */
  private static instantOf(genTime: string): Date {
    const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.(\d{1,3}))?Z$/u.exec(genTime);
    if (match === null) return new Date(Number.NaN);
    const millis = match[7] === undefined ? 0 : Number(match[7].padEnd(3, '0'));
    return new Date(
      Date.UTC(
        Number(match[1]),
        Number(match[2]) - 1,
        Number(match[3]),
        Number(match[4]),
        Number(match[5]),
        Number(match[6]),
        millis,
      ),
    );
  }

  /**
   * 构造 `malformed` 结论（没有任何可证明的验证事实）。
   * @param statusName 已读到的 TSA 状态名（未知时 `unknown`）。
   * @param detail 具体原因。
   * @returns 结论。
   */
  private static malformed(statusName: string, detail: string): Rfc3161Verdict {
    return Rfc3161Verifier.draftOf({
      status: 'malformed',
      statusName,
      imprintMatched: false,
      signatureChecked: false,
      signatureVerified: false,
      genTime: undefined,
      signerFingerprint: undefined,
      hashAlgorithmOid: undefined,
      problems: [{ code: 'ANCHOR_MALFORMED', detail }],
    });
  }

  /**
   * 统一构造公开 verdict（可选字段按 exactOptionalPropertyTypes 条件展开）。
   * @param draft 内部草稿。
   * @returns 公开结论。
   */
  private static draftOf(draft: VerdictDraft): Rfc3161Verdict {
    return {
      status: draft.status,
      statusName: draft.statusName,
      imprintMatched: draft.imprintMatched,
      signatureChecked: draft.signatureChecked,
      signatureVerified: draft.signatureVerified,
      chainChecked: draft.chainChecked ?? false,
      chainTrusted: draft.chainTrusted ?? false,
      nonceChecked: draft.nonceChecked ?? false,
      nonceMatched: draft.nonceMatched ?? false,
      revocationChecked: draft.revocationChecked ?? false,
      revoked: draft.revoked ?? false,
      ...(draft.genTime !== undefined ? { genTime: draft.genTime } : {}),
      ...(draft.nonce !== undefined ? { nonce: draft.nonce } : {}),
      ...(draft.genTimeAgeMs !== undefined ? { genTimeAgeMs: draft.genTimeAgeMs } : {}),
      ...(draft.genTimePrecisionMs !== undefined
        ? { genTimePrecisionMs: draft.genTimePrecisionMs }
        : {}),
      ...(draft.signerFingerprint !== undefined
        ? { signerFingerprint: draft.signerFingerprint }
        : {}),
      ...(draft.hashAlgorithmOid !== undefined
        ? { hashAlgorithmOid: draft.hashAlgorithmOid }
        : {}),
      problems: draft.problems,
    };
  }
}


