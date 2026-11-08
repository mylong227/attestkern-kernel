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
import {
  createHash,
  createPublicKey,
  timingSafeEqual,
  verify as cryptoVerify,
  X509Certificate,
} from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import type {
  AnchorVerificationStatus,
  ReceiptProblemCode,
} from '../../../contracts/ports/receipts/auditPack.ts';
import { ErrorMessage } from '../../util/errorMessage.ts';
import { DerElement } from './derElement.ts';
import { DerError } from './derError.ts';
import {
  Rfc3161CertificateChain,
  type Rfc3161ChainInput,
} from './rfc3161CertificateChain.ts';
import {
  Rfc3161Revocation,
  type Rfc3161RevocationEvidence,
} from './rfc3161Revocation.ts';
import {
  Rfc3161Oids,
  type Rfc3161HashAlgorithm,
  type Rfc3161SignatureAlgorithm,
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

/** PKIStatusInfo（只取 status；其余字段允许存在但忽略）。 */
interface ParsedResponse {
  readonly status: number;
  readonly statusName: string;
  readonly token: DerElement | undefined;
}

/** TSTInfo 中验证所需的字段。 */
interface ParsedTstInfo {
  readonly policyOid: string;
  readonly hashAlgorithmOid: string;
  readonly hashedMessage: Buffer;
  readonly genTime: string;
  /** TSTInfo.nonce（规范化十六进制；未携带时 undefined）。 */
  readonly nonce?: string | undefined;
  /** genTime 声明精度（毫秒：整秒 1000 / 毫秒 1）。 */
  readonly genTimePrecisionMs: number;
}

/** SignerInfo 中验证所需的字段（算法 OID 保留原始值，支持性由调用处判定）。 */
interface ParsedSignerInfo {
  readonly digestAlgorithmOid: string;
  readonly signatureAlgorithmOid: string;
  readonly signedAttrs: DerElement | undefined;
  readonly signature: Buffer;
}

/** SignedData 中验证所需的字段。 */
interface ParsedSignedData {
  readonly eContent: Buffer;
  readonly signerInfo: ParsedSignerInfo;
}

/** 信任输入解析结果。 */
interface TrustMaterial {
  readonly key: KeyObject;
  readonly fingerprint: string;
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
  /** 令牌字节上限（1 MiB）：超过直接 malformed，不解析。 */
  public static readonly MAX_TOKEN_BYTES = 1_048_576;

  /** 规范 base64（长度必须是 4 的倍数，尾部至多两个 `=`）。 */
  private static readonly BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

  /** PKIStatusInfo.status 名称（RFC 3161 §2.4.2）。 */
  private static readonly STATUS_NAMES: Readonly<Record<number, string>> = {
    0: 'granted',
    1: 'grantedWithMods',
    2: 'rejection',
    3: 'waiting',
    4: 'revocationWarning',
    5: 'revocationNotification',
  };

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
      const tokenBytes = Rfc3161Verifier.decodeToken(tokenBase64);
      const response = Rfc3161Verifier.parseResponse(tokenBytes);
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
      const signedData = Rfc3161Verifier.parseSignedData(token);
      const tstInfo = Rfc3161Verifier.parseTstInfo(signedData.eContent);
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
          response.statusName,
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
          material = Rfc3161Verifier.resolveTrust(trust);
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
      if (signedData.signerInfo.signedAttrs !== undefined) {
        const contentDigest = createHash(digestAlgorithm.hash)
          .update(signedData.eContent)
          .digest();
        let messageDigest: Buffer;
        try {
          messageDigest = Rfc3161Verifier.messageDigestOf(signedData.signerInfo.signedAttrs);
        } catch (error) {
          return Rfc3161Verifier.signatureInvalid(base, material, chainFacts, {
            code: 'ANCHOR_SIGNATURE_INVALID',
            detail: KernelTexts.get('rfc3161Verifier.verify.detail.17', { arg0: String(ErrorMessage.of(error)) }),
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
      }
      const signedBytes =
        signedData.signerInfo.signedAttrs !== undefined
          ? Rfc3161Verifier.signedAttrsBytes(signedData.signerInfo.signedAttrs)
          : signedData.eContent;
      const signatureVerified = Rfc3161Verifier.verifySignature(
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
      return Rfc3161Verifier.draftOf({
        ...base,
        status: 'verified',
        imprintMatched: true,
        signatureChecked: true,
        signatureVerified: true,
        ...chainFacts,
        signerFingerprint: material.fingerprint,
        revocationChecked,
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
   * 解码并检查令牌 base64（规范编码 + 1 MiB 上限）。
   * @param tokenBase64 令牌 base64。
   * @returns 原始字节。
   * @throws DerError 非法 base64 / 空 / 超限时抛出。
   */
  private static decodeToken(tokenBase64: string): Buffer {
    const text = tokenBase64.trim();
    if (text.length === 0) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.decodeToken.error.1'));
    }
    const maxBase64Length = Math.ceil((Rfc3161Verifier.MAX_TOKEN_BYTES * 4) / 3) + 4;
    if (text.length > maxBase64Length) {
      throw new DerError(
        KernelTexts.get('rfc3161Verifier.decodeToken.error.2', { arg0: String(text.length), arg1: String(Rfc3161Verifier.MAX_TOKEN_BYTES) }),
      );
    }
    if (text.length % 4 !== 0 || !Rfc3161Verifier.BASE64_PATTERN.test(text)) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.decodeToken.error.3'));
    }
    const bytes = Buffer.from(text, 'base64');
    if (bytes.length === 0) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.decodeToken.error.4'));
    }
    if (bytes.length > Rfc3161Verifier.MAX_TOKEN_BYTES) {
      throw new DerError(
        KernelTexts.get('rfc3161Verifier.decodeToken.error.5', { arg0: String(bytes.length), arg1: String(Rfc3161Verifier.MAX_TOKEN_BYTES) }),
      );
    }
    if (bytes.toString('base64') !== text) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.decodeToken.error.6'));
    }
    return bytes;
  }

  /**
   * 解析 TimeStampResp（status + 可选 token）。
   * @param bytes 令牌原始字节。
   * @returns status/statusName/token。
   * @throws DerError 结构畸形时抛出。
   */
  private static parseResponse(bytes: Buffer): ParsedResponse {
    const response = DerElement.parseSingle(bytes, 'TimeStampResp');
    DerElement.expect(response, 0x30, 'TimeStampResp');
    if (response.children.length === 0) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseResponse.error.1'));
    }
    if (response.children.length > 2) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseResponse.error.2'));
    }
    const statusInfo = DerElement.expect(response.children[0], 0x30, 'PKIStatusInfo');
    const status = DerElement.expect(statusInfo.children[0], 0x02, 'PKIStatusInfo.status').integer();
    const token =
      response.children[1] === undefined
        ? undefined
        : DerElement.expect(response.children[1], 0x30, 'TimeStampToken');
    return { status, statusName: Rfc3161Verifier.statusNameOf(status), token };
  }

  /**
   * 解析 TimeStampToken 的 CMS SignedData 与唯一 SignerInfo。
   * @param token TimeStampToken 元素。
   * @returns eContent 字节 + SignerInfo。
   * @throws DerError 结构畸形或签名者数量不为 1 时抛出。
   */
  private static parseSignedData(token: DerElement): ParsedSignedData {
    const contentInfo = DerElement.expect(token, 0x30, 'ContentInfo');
    if (contentInfo.children.length !== 2) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseSignedData.error.1'));
    }
    const contentType = DerElement.expect(
      contentInfo.children[0],
      0x06,
      'ContentInfo.contentType',
    ).oid();
    if (contentType !== Rfc3161Oids.SIGNED_DATA) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseSignedData.error.2', { arg0: String(contentType) }));
    }
    const explicit = contentInfo.children[1];
    if (explicit === undefined || !explicit.isContext(0) || !explicit.constructed) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseSignedData.error.3'));
    }
    const signedData = DerElement.expect(explicit.children[0], 0x30, 'SignedData');
    const fields = signedData.children;
    if (fields.length < 4) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseSignedData.error.4'));
    }
    DerElement.expect(fields[0], 0x02, 'SignedData.version');
    DerElement.expect(fields[1], 0x31, 'SignedData.digestAlgorithms');
    const encap = DerElement.expect(fields[2], 0x30, 'SignedData.encapContentInfo');
    let cursor = 3;
    if (fields[cursor] !== undefined && fields[cursor]!.isContext(0)) cursor += 1; // certificates
    if (fields[cursor] !== undefined && fields[cursor]!.isContext(1)) cursor += 1; // crls
    const signerInfos = DerElement.expect(fields[cursor], 0x31, 'SignedData.signerInfos');
    if (cursor !== fields.length - 1) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseSignedData.error.5'));
    }
    if (signerInfos.children.length !== 1) {
      throw new DerError(
        KernelTexts.get('rfc3161Verifier.parseSignedData.error.6', { arg0: String(signerInfos.children.length) }),
      );
    }
    const eContent = Rfc3161Verifier.parseEncapContent(encap);
    const signerInfo = Rfc3161Verifier.parseSignerInfo(signerInfos.children[0]!);
    return { eContent, signerInfo };
  }

  /**
   * 解析 EncapsulatedContentInfo，取出 eContent 原始字节。
   * @param encap EncapsulatedContentInfo 元素。
   * @returns TSTInfo DER 字节。
   * @throws DerError eContentType 不是 id-ct-TSTInfo 或 eContent 缺失/错型时抛出。
   */
  private static parseEncapContent(encap: DerElement): Buffer {
    if (encap.children.length !== 2) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseEncapContent.error.1'));
    }
    const eContentType = DerElement.expect(
      encap.children[0],
      0x06,
      'EncapsulatedContentInfo.eContentType',
    ).oid();
    if (eContentType !== Rfc3161Oids.TST_INFO) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseEncapContent.error.2', { arg0: String(eContentType) }));
    }
    const wrapper = encap.children[1]!;
    if (!wrapper.isContext(0) || !wrapper.constructed || wrapper.children.length !== 1) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseEncapContent.error.3'));
    }
    return DerElement.expect(wrapper.children[0], 0x04, 'eContent').octetString();
  }

  /**
   * 解析 SignerInfo（version/sid/digestAlgorithm/[signedAttrs]/signatureAlgorithm/signature）。
   * @param element SignerInfo 元素。
   * @returns 算法 OID、signedAttrs（若有）与签名字节。
   * @throws DerError 结构畸形时抛出。
   */
  private static parseSignerInfo(element: DerElement): ParsedSignerInfo {
    const fields = element.children;
    let cursor = 0;
    DerElement.expect(fields[cursor], 0x02, 'SignerInfo.version');
    cursor += 1;
    const sid = fields[cursor];
    if (sid === undefined) throw new DerError(KernelTexts.get('rfc3161Verifier.parseSignerInfo.error.1'));
    if (sid.tag !== 0x30 && !sid.isContext(0)) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseSignerInfo.error.2'));
    }
    if (sid.tag === 0x30 && sid.children.length !== 2) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseSignerInfo.error.3'));
    }
    cursor += 1;
    const digest = DerElement.expect(fields[cursor], 0x30, 'SignerInfo.digestAlgorithm');
    const digestAlgorithmOid = DerElement.expect(
      digest.children[0],
      0x06,
      'digestAlgorithm.algorithm',
    ).oid();
    cursor += 1;
    let signedAttrs: DerElement | undefined;
    if (fields[cursor] !== undefined && fields[cursor]!.isContext(0)) {
      signedAttrs = fields[cursor];
      cursor += 1;
    }
    const signatureAlgorithm = DerElement.expect(
      fields[cursor],
      0x30,
      'SignerInfo.signatureAlgorithm',
    );
    const signatureAlgorithmOid = DerElement.expect(
      signatureAlgorithm.children[0],
      0x06,
      'signatureAlgorithm.algorithm',
    ).oid();
    cursor += 1;
    const signature = DerElement.expect(fields[cursor], 0x04, 'SignerInfo.signature');
    cursor += 1;
    if (fields[cursor] !== undefined && fields[cursor]!.isContext(1)) cursor += 1; // unsignedAttrs
    if (cursor !== fields.length) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseSignerInfo.error.4'));
    }
    return {
      digestAlgorithmOid,
      signatureAlgorithmOid,
      signedAttrs,
      signature: signature.octetString(),
    };
  }

  /**
   * 解析 TSTInfo（version/policy/messageImprint/serialNumber/genTime；其余可选字段忽略）。
   * @param bytes eContent 原始字节（TSTInfo DER）。
   * @returns 验证所需字段。
   * @throws DerError 结构畸形或 version ≠ 1 时抛出。
   */
  private static parseTstInfo(bytes: Buffer): ParsedTstInfo {
    const tstInfo = DerElement.parseSingle(bytes, 'TSTInfo');
    DerElement.expect(tstInfo, 0x30, 'TSTInfo');
    if (tstInfo.children.length < 5) {
      throw new DerError(
        KernelTexts.get('rfc3161Verifier.parseTstInfo.error.1'),
      );
    }
    const version = DerElement.expect(tstInfo.children[0], 0x02, 'TSTInfo.version').integer();
    if (version !== 1) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseTstInfo.error.2', { arg0: String(version) }));
    }
    const policyOid = DerElement.expect(tstInfo.children[1], 0x06, 'TSTInfo.policy').oid();
    const imprint = DerElement.expect(tstInfo.children[2], 0x30, 'TSTInfo.messageImprint');
    if (imprint.children.length !== 2) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseTstInfo.error.3'));
    }
    const algorithm = DerElement.expect(
      imprint.children[0],
      0x30,
      'messageImprint.hashAlgorithm',
    );
    const hashAlgorithmOid = DerElement.expect(
      algorithm.children[0],
      0x06,
      'hashAlgorithm.algorithm',
    ).oid();
    const hashedMessage = DerElement.expect(
      imprint.children[1],
      0x04,
      'messageImprint.hashedMessage',
    ).octetString();
    DerElement.expect(tstInfo.children[3], 0x02, 'TSTInfo.serialNumber');
    const genTime = DerElement.expect(tstInfo.children[4], 0x18, 'TSTInfo.genTime').generalizedTime();
    const fraction = /\.(\d{1,3})Z$/u.exec(genTime)?.[1];
    const genTimePrecisionMs = fraction === undefined ? 1000 : 10 ** (3 - fraction.length);
    let nonce: string | undefined;
    for (const child of tstInfo.children.slice(5)) {
      // TSTInfo 的可选字段顺序固定：accuracy(SEQUENCE) / ordering(BOOLEAN) /
      // nonce(INTEGER) / tsa([0]) / extensions([1])。只取 nonce，其它忽略。
      if (child.tag === 0x02 && child.constructed === false) {
        nonce = Rfc3161Verifier.nonceOf(child.content);
        break;
      }
    }
    return { policyOid, hashAlgorithmOid, hashedMessage, genTime, genTimePrecisionMs, ...(nonce !== undefined ? { nonce } : {}) };
  }

  /**
   * INTEGER 内容 → 规范化十六进制（去前导零；0 记作 `'0'`）。
   * @param content INTEGER 的原始内容字节。
   * @returns 十六进制字符串。
   */
  private static nonceOf(content: Buffer): string {
    const hex = content.toString('hex').replace(/^0+/u, '');
    return hex === '' ? '0' : hex;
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
   * 取 signedAttrs 中 id-messageDigest 属性的值（CMS 强制存在）。
   * @param signedAttrs signedAttrs 元素（[0] IMPLICIT SET OF Attribute）。
   * @returns messageDigest 的 OCTET STRING 内容。
   * @throws DerError 结构畸形、缺失或值数量不为 1 时抛出。
   */
  private static messageDigestOf(signedAttrs: DerElement): Buffer {
    if (!signedAttrs.isContext(0) || !signedAttrs.constructed) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.messageDigestOf.error.1'));
    }
    for (const attribute of signedAttrs.children) {
      const type = DerElement.expect(attribute.children[0], 0x06, 'Attribute.attrType').oid();
      if (type !== Rfc3161Oids.MESSAGE_DIGEST) continue;
      const values = DerElement.expect(attribute.children[1], 0x31, 'Attribute.attrValues');
      if (values.children.length !== 1) {
        throw new DerError(KernelTexts.get('rfc3161Verifier.messageDigestOf.error.2'));
      }
      return DerElement.expect(values.children[0], 0x04, 'messageDigest').octetString();
    }
    throw new DerError(KernelTexts.get('rfc3161Verifier.messageDigestOf.error.3'));
  }

  /**
   * 把 signedAttrs 还原为**签名输入**（DER `SET OF Attribute`，tag 0x31）。
   *
   * CMS 规定：signedAttrs 的签名覆盖其 DER 编码，但 SignerInfo 里该字段以
   * `[0] IMPLICIT`（0xA0）出现；签名输入必须把标签换回 SET（0x31），内容不变。
   * @param signedAttrs signedAttrs 元素。
   * @returns 用于 verify 的字节。
   * @throws DerError 不是 [0] 构造集时抛出。
   */
  private static signedAttrsBytes(signedAttrs: DerElement): Buffer {
    if (!signedAttrs.isContext(0) || !signedAttrs.constructed) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.signedAttrsBytes.error.1'));
    }
    return Buffer.concat([
      Buffer.from([0x31]),
      Rfc3161Verifier.derLength(signedAttrs.content.length),
      signedAttrs.content,
    ]);
  }

  /**
   * DER 长度头（最小编码：< 128 用单字节，否则长式）。
   * @param length 内容长度。
   * @returns 长度头字节。
   */
  private static derLength(length: number): Buffer {
    if (length < 0x80) return Buffer.from([length]);
    const bytes: number[] = [];
    let value = length;
    while (value > 0) {
      bytes.unshift(value & 0xff);
      value = Math.floor(value / 256);
    }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
  }

  /**
   * 用信任输入解析出公钥与指纹。
   * @param trust 信任输入。
   * @returns 公钥 + 指纹。
   * @throws Error 信任材料不可解析时抛出（调用处转成 `untrusted`）。
   */
  private static resolveTrust(trust: Rfc3161TrustInput): TrustMaterial {
    if (trust.kind === 'spki') {
      if (trust.publicKeyPem.trim() === '') {
        throw new DerError(KernelTexts.get('rfc3161Verifier.resolveTrust.error.1'));
      }
      const key = createPublicKey({ key: trust.publicKeyPem, format: 'pem' });
      return { key, fingerprint: Rfc3161Verifier.fingerprintOf(key) };
    }
    if (trust.kind === 'certificate') {
      if (trust.certificatePem.trim() === '') {
        throw new DerError(KernelTexts.get('rfc3161Verifier.resolveTrust.error.2'));
      }
      const certificate = new X509Certificate(trust.certificatePem);
      return {
        key: certificate.publicKey,
        fingerprint: Rfc3161Verifier.fingerprintOf(certificate.publicKey),
      };
    }
    throw new DerError(KernelTexts.get('rfc3161Verifier.resolveTrust.error.3'));
  }

  /**
   * 公钥指纹：SPKI DER 的 SHA-256（冒号大写十六进制，形如 X.509 fingerprint）。
   * @param key 公钥。
   * @returns 指纹文本。
   */
  private static fingerprintOf(key: KeyObject): string {
    const exported = key.export({ type: 'spki', format: 'der' });
    const bytes = Buffer.isBuffer(exported) ? exported : Buffer.from(exported);
    const hex = createHash('sha256').update(bytes).digest('hex').toUpperCase();
    const pairs: string[] = [];
    for (let index = 0; index < hex.length; index += 2) {
      pairs.push(hex.slice(index, index + 2));
    }
    return pairs.join(':');
  }

  /**
   * CMS 签名验证（node:crypto；异常一律视为验证失败）。
   * @param algorithm 签名算法。
   * @param data 签名覆盖的字节。
   * @param key 信任公钥。
   * @param signature 签名字节。
   * @returns 是否验证通过。
   */
  private static verifySignature(
    algorithm: Rfc3161SignatureAlgorithm,
    data: Buffer,
    key: KeyObject,
    signature: Buffer,
  ): boolean {
    try {
      return cryptoVerify(algorithm.hash, data, key, signature);
    } catch {
      return false;
    }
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

  /**
   * status 数值 → 名称。
   * @param status PKIStatusInfo.status。
   * @returns 名称（未知值给 `unknown(N)`，不伪造）。
   */
  private static statusNameOf(status: number): string {
    return Rfc3161Verifier.STATUS_NAMES[status] ?? `unknown(${String(status)})`;
  }
}
