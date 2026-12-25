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
 * ## 明确**不**验证（见 docs/SECURITY.md §3）
 *
 *  - CRL / OCSP 吊销查询（离线复核器不出网）；
 *  - 完整 RFC 5280 证书策略链 / 名称约束；
 *  - nonce 回验**仅在调用方提供 xpectedNonce 时**执行（令牌自身不携带调用方 nonce）。
 *
 * 所有解析都有深度/节点/字节上限；`verify` 不向外抛裸异常，畸形输入一律转成结构化问题。
 */
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import { Rfc3161TokenParser } from './rfc3161TokenParser.ts';
import { Rfc3161Checks } from './rfc3161Verifier/rfc3161Checks.ts';
export type { Rfc3161Problem } from "./rfc3161Verifier/rfc3161Problem.ts";
export type { Rfc3161ProblemCode } from "./rfc3161Verifier/rfc3161ProblemCode.ts";
export type { Rfc3161TrustInput } from "./rfc3161Verifier/rfc3161TrustInput.ts";
export type { Rfc3161Verdict } from "./rfc3161Verifier/rfc3161Verdict.ts";
export type { Rfc3161VerdictStatus } from "./rfc3161Verifier/rfc3161VerdictStatus.ts";
export type { Rfc3161VerifyOptions } from "./rfc3161Verifier/rfc3161VerifyOptions.ts";

import type { Rfc3161VerifyOptions } from "./rfc3161Verifier/rfc3161VerifyOptions.ts";
import type { Rfc3161Verdict } from "./rfc3161Verifier/rfc3161Verdict.ts";

/** RFC 3161 时间戳令牌验证器（单次显式时间优先于实例时钟）。 */
export class Rfc3161Verifier {
  private readonly now: () => Date;

  public constructor(now: () => Date = () => new Date()) {
    this.now = now;
  }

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
    return defaultTimestampVerifier.verify(tokenBase64, payload, options);
  }

  public verify(tokenBase64: string, payload: Buffer, options: Rfc3161VerifyOptions = {}): Rfc3161Verdict {
    try {
      if (!Buffer.isBuffer(payload)) {
        return Rfc3161Checks.malformed(
          'unknown',
          `payload 必须是原始载荷字节（Buffer）——无法重算 messageImprint`,
        );
      }
      const tokenBytes = Rfc3161TokenParser.decodeToken(tokenBase64);
      const response = Rfc3161TokenParser.parseResponse(tokenBytes);
      if (response.status !== 0 && response.status !== 1) {
        return Rfc3161Checks.malformed(
          response.statusName,
          `TSA 未授予令牌：status=${String(response.statusName)}(${String(response.status)})——没有可验证的 TimeStampToken`,
        );
      }
      const token = response.token;
      if (token === undefined) {
        return Rfc3161Checks.malformed(
          response.statusName,
          `TimeStampResp 未携带 timeStampToken（status 已授予但无可验证令牌）`,
        );
      }
      const signedData = Rfc3161TokenParser.parseSignedData(token);
      const tstInfo = Rfc3161TokenParser.parseTstInfo(signedData.eContent);
      const now = options.now ?? this.now();
      const genTimeAgeMs = now.getTime() - Rfc3161Checks.instantOf(tstInfo.genTime).getTime();
      // 2026-12-12 CR4：某串既可能是「十进制写法」也可能是「十六进制写法」（`0123…` 同时合法），
      // 两种解释都算同一个 nonce —— 见 `nonceCandidatesOf`。写入端存的是 hex（`Rfc3161Anchor`），
      // 旧实现按十进制优先解释，约 1/1800 的诚实锚定会被判 `ANCHOR_NONCE_MISMATCH`。
      const expectedNonces =
        options.expectedNonce === undefined
          ? undefined
          : Rfc3161Checks.nonceCandidatesOf(options.expectedNonce);
      const nonceChecked = options.expectedNonce !== undefined;
      const nonceMatched =
        nonceChecked &&
        expectedNonces !== undefined &&
        tstInfo.nonce !== undefined &&
        expectedNonces.includes(tstInfo.nonce);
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
      const nonceVerdict = Rfc3161Checks.checkNonce(base, tstInfo, options);
      if (nonceVerdict !== undefined) return nonceVerdict;
      const timeVerdict = Rfc3161Checks.checkTime(base, options);
      if (timeVerdict !== undefined) return timeVerdict;
      const imprint = Rfc3161Checks.checkImprint({
        base,
        tstInfo,
        payload,
      });
      if (!('hashAlgorithm' in imprint)) return imprint;
      const trustAndSignature = Rfc3161Checks.checkTrustAndSignature({
        base,
        signedData,
        tstInfo,
        statusName: response.statusName,
        options,
      });
      if (!('facts' in trustAndSignature)) return trustAndSignature;
      const facts = trustAndSignature.facts;
      const revocation = Rfc3161Checks.checkRevocation({ base, options, tstInfo, facts });
      if (!('passed' in revocation)) return revocation;
      return Rfc3161Checks.draftOf({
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
      return Rfc3161Checks.malformed(
        'unknown',
        `令牌解析/验证失败：${String(ErrorMessage.of(error))}`,
      );
    }
  }


}

const defaultTimestampVerifier = new Rfc3161Verifier();
