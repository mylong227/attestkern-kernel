import { createHash, timingSafeEqual } from 'node:crypto';
import { ErrorMessage } from '../../../../foundation/errorMessage.ts';
import { Rfc3161CertificateChain } from '../rfc3161CertificateChain.ts';
import { Rfc3161Oids, type Rfc3161HashAlgorithm } from '../rfc3161Oids.ts';
import { Rfc3161Revocation } from '../rfc3161Revocation.ts';
import { Rfc3161TokenParser, type ParsedSignedData, type ParsedTstInfo } from '../rfc3161TokenParser.ts';
import { Rfc3161TrustResolver, type TrustMaterial } from '../rfc3161TrustResolver.ts';
import type { Rfc3161Problem } from './rfc3161Problem.ts';
import type { Rfc3161VerifyOptions } from './rfc3161VerifyOptions.ts';
import type { Rfc3161Verdict } from './rfc3161Verdict.ts';
import type { SignatureFacts } from './signatureFacts.ts';
import type { VerdictBase } from './verdictBase.ts';
import type { VerdictDraft } from './verdictDraft.ts';

/** RFC 3161 令牌各阶段纯检查与结论构造（无 I/O，结果只取决于已解析材料与显式选项）。 */
export class Rfc3161Checks {
  /**
   * 阶段三：摘要算法支持性 + messageImprint 比对。
   * @param input 解析事实与载荷。
   * @returns 失败结论或摘要算法。
   */
  public static checkImprint(input: {
    readonly base: VerdictBase;
    readonly tstInfo: ParsedTstInfo;
    readonly payload: Buffer;
  }): Rfc3161Verdict | { readonly hashAlgorithm: Rfc3161HashAlgorithm } {
    const { base, tstInfo, payload } = input;
    const hashAlgorithm = Rfc3161Oids.hashOf(tstInfo.hashAlgorithmOid);
    if (hashAlgorithm === undefined) {
      return Rfc3161Checks.draftOf({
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
              `messageImprint 摘要算法 OID ${String(tstInfo.hashAlgorithmOid)} 不受支持` +
              `（仅支持 SHA-256/SHA-384/SHA-512）——无法重算 imprint`,
          },
        ],
      });
    }
    const imprintMatched = Rfc3161Checks.imprintOf(hashAlgorithm, payload, tstInfo);
    if (!imprintMatched) {
      return Rfc3161Checks.draftOf({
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
              `TSTInfo.messageImprint 与本回执载荷摘要不符（${String(hashAlgorithm.hash)}）——` +
              `换锚/错配，或 payload 已被改动`,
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
  public static checkTrustAndSignature(input: {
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
      return Rfc3161Checks.draftOf({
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
              `CMS 摘要/签名算法不受支持（digest=${String(signedData.signerInfo.digestAlgorithmOid)}, ` +
              `signature=${String(signedData.signerInfo.signatureAlgorithmOid)}）——无法验证 CMS 签名`,
          },
        ],
      });
    }
    if (digestAlgorithm.hash !== signatureAlgorithm.hash) {
      return Rfc3161Checks.malformed(
        statusName,
        `CMS digestAlgorithm 与签名算法内嵌摘要不一致（${String(digestAlgorithm.hash)} ≠ ${String(signatureAlgorithm.hash)}）`,
      );
    }
    const trust = options.trust;
    if (trust === undefined) {
      return Rfc3161Checks.draftOf({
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
              `messageImprint 匹配，但未提供 TSA 信任输入（SPKI/证书/证书链）——` +
              `CMS 签名未验证，锚定未证明（绝不判 verified）`,
          },
        ],
      });
    }
    const resolved = Rfc3161Checks.resolveTrustMaterial({ base, tstInfo, options, trust });
    if (!('material' in resolved)) return resolved;
    const { material, chainChecked, leafCertificatePem, issuerCertificatePem } = resolved;
    const chainFacts = chainChecked ? { chainChecked: true, chainTrusted: true } : {};
    const attrsVerdict = Rfc3161Checks.checkSignedAttrs({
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
      return Rfc3161Checks.signatureInvalid(base, material, chainFacts, {
        code: 'ANCHOR_SIGNATURE_INVALID',
        detail:
          `CMS 签名验证失败（${String(signatureAlgorithm.scheme)}-${String(signatureAlgorithm.hash)}）——` +
          `eContent/signedAttrs 被改，或签名与信任密钥不匹配`,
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
  public static checkSignedAttrs(input: {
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
      return Rfc3161Checks.signatureInvalid(base, material, chainFacts, {
        code: 'ANCHOR_SIGNATURE_INVALID',
        detail: `signedAttrs 不可用：${String(ErrorMessage.of(error))}`,
      });
    }
    if (!contentDigest.equals(messageDigest)) {
      return Rfc3161Checks.signatureInvalid(base, material, chainFacts, {
        code: 'ANCHOR_SIGNATURE_INVALID',
        detail:
          `signedAttrs.messageDigest 与 eContent 哈希不符（eContent 被替换）——` +
          `CMS 签名不覆盖当前 TSTInfo`,
      });
    }
    return undefined;
  }

  /**
   * 阶段五：可选吊销证据（CRL/OCSP）。
   * @param input 签名事实与调用方选项。
   * @returns 失败结论或吊销检查事实。
   */
  public static checkRevocation(input: {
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
        return Rfc3161Checks.draftOf({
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
              detail: `提供了 revocation 证据，但信任输入不含证书（SPKI）——无法确定被检查的叶子证书`,
            },
          ],
        });
      }
      const revocation = Rfc3161Revocation.check(options.revocation, {
        leafCertificatePem,
        ...(issuerCertificatePem !== undefined
          ? { issuerCertificatePem }
          : {}),
        genTime: Rfc3161Checks.instantOf(tstInfo.genTime),
      });
      if (!revocation.checked) {
        return Rfc3161Checks.draftOf({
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
              detail: `吊销证据无法证明状态：${String(revocation.detail ?? `未检查`)}`,
            },
          ],
        });
      }
      if (revocation.revoked) {
        return Rfc3161Checks.draftOf({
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
              // 吊销命中结论恒带 detail（CRL/OCSP 命中序列号）；`??` 只为类型收口。
              /* v8 ignore next 1 */
              detail: `TSA 证书已吊销：${String(revocation.detail ?? `CRL/OCSP 命中`)}`,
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
  public static checkNonce(
    base: VerdictBase,
    tstInfo: ParsedTstInfo,
    options: Rfc3161VerifyOptions,
  ): Rfc3161Verdict | undefined {
    if (!base.nonceChecked) return undefined;
    // nonceChecked 恒等于「调用方给了 expectedNonce」（构造结论时同一判据），故此处必有值。
    const expectedNonces = Rfc3161Checks.nonceCandidatesOf(options.expectedNonce!);
    const reject = (detail: string): Rfc3161Verdict =>
      Rfc3161Checks.draftOf({
        ...base,
        status: 'untrusted',
        imprintMatched: false,
        signatureChecked: false,
        signatureVerified: false,
        signerFingerprint: undefined,
        problems: [{ code: 'ANCHOR_NONCE_MISMATCH', detail }],
      });
    if (expectedNonces === undefined) {
      return reject(
        `expectedNonce 不是可解析的十进制/十六进制整数：${String(options.expectedNonce)}`,
      );
    }
    if (tstInfo.nonce === undefined) {
      return reject(`调用方给了 expectedNonce，但令牌 TSTInfo 未携带 nonce——无法证明非重放`);
    }
    if (!base.nonceMatched) {
      return reject(
        `TSTInfo.nonce（${String(tstInfo.nonce)}）≠ expectedNonce（${String(options.expectedNonce)}）`,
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
  public static checkTime(
    base: VerdictBase,
    options: Rfc3161VerifyOptions,
  ): Rfc3161Verdict | undefined {
    const maxFutureSkewMs = options.maxFutureSkewMs ?? 300_000;
    const reject = (detail: string, code: 'ANCHOR_TIME_INVALID'): Rfc3161Verdict =>
      Rfc3161Checks.draftOf({
        ...base,
        status: 'untrusted',
        imprintMatched: false,
        signatureChecked: false,
        signatureVerified: false,
        signerFingerprint: undefined,
        problems: [{ code, detail }],
      });
    if (!Number.isFinite(base.genTimeAgeMs)) {
      return reject('时间戳或复核时钟无效', 'ANCHOR_TIME_INVALID');
    }
    if (base.genTimeAgeMs < -maxFutureSkewMs) {
      return reject(
        `genTime 在未来 ${String(-base.genTimeAgeMs)}ms（允许偏移 ${String(maxFutureSkewMs)}ms）——` + `拒绝未来令牌`,
        'ANCHOR_TIME_INVALID',
      );
    }
    if (options.maxAgeMs !== undefined && base.genTimeAgeMs > options.maxAgeMs) {
      return reject(
        `genTime 年龄 ${String(base.genTimeAgeMs)}ms 超过 maxAgeMs=${String(options.maxAgeMs)}——` + `令牌过旧`,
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
  public static imprintOf(
    algorithm: Rfc3161HashAlgorithm,
    payload: Buffer,
    tstInfo: ParsedTstInfo,
  ): boolean {
    const expected = createHash(algorithm.hash).update(payload).digest();
    if (expected.length !== tstInfo.hashedMessage.length) return false;
    return timingSafeEqual(expected, tstInfo.hashedMessage);
  }

  /**
   * 规范化调用方给出的 nonce：纯十进制与纯十六进制**都算合法**，两种解释都返回。
   *
   * 为什么返回候选集而不是单个值（2026-12-12 CR4）：写法本身有歧义——`"0123456789012345"`
   * 既是十进制也是十六进制。写入端（`Rfc3161Anchor`）存 hex，旧读端按十进制优先解释，
   * 于是「16 个 nibble 全落在 0-9」的 hex nonce（概率 (10/16)^16 ≈ 5.5e-4）必然判不符，
   * 一份真实可验签的 TSA 令牌被确定性地误判为 `ANCHOR_NONCE_MISMATCH`。
   * 接受同一字符串的两种解释不削弱绑定（两者都是该字符串的确定性函数）。
   * @param value 期望 nonce。
   * @returns 候选十六进制形式（去前导零）；非法时 undefined。
   */
  public static nonceCandidatesOf(value: string): readonly string[] | undefined {
    const trimmed = value.trim().replace(/^0[xX]/u, '');
    if (trimmed === '') return undefined;
    const candidates: string[] = [];
    if (/^\d+$/u.test(trimmed)) {
      const decimal = BigInt(trimmed).toString(16);
      if (decimal !== '') candidates.push(decimal);
    }
    if (/^[0-9a-fA-F]+$/u.test(trimmed)) {
      const hex = trimmed.toLowerCase().replace(/^0+/u, '');
      if (hex !== '' && !candidates.includes(hex)) candidates.push(hex);
    }
    return candidates.length === 0 ? undefined : candidates;
  }

  /**
   * 构造 `signature-invalid` 结论（签名已检查但未通过）。
   * @param base 已解析出的 statusName/genTime/hashAlgorithmOid。
   * @param material 信任材料（给出签名者指纹）。
   * @param problem 具体问题。
   * @returns 结论。
   */
  public static signatureInvalid(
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
    return Rfc3161Checks.draftOf({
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
  public static instantOf(genTime: string): Date {
    const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.(\d{1,3}))?Z$/u.exec(genTime);
    // 调用方传的是 Rfc3161TokenParser 已按同一正则校验过的 genTime 原文；此处恒命中。
    /* v8 ignore next 1 */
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
  public static malformed(statusName: string, detail: string): Rfc3161Verdict {
    return Rfc3161Checks.draftOf({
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
  public static draftOf(draft: VerdictDraft): Rfc3161Verdict {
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

  /** 解析链/证书/SPKI 信任材料；链或材料不可用返回 fail-closed 结论。 */
  private static resolveTrustMaterial(input: {
    readonly base: VerdictBase;
    readonly tstInfo: ParsedTstInfo;
    readonly options: Rfc3161VerifyOptions;
    readonly trust: NonNullable<Rfc3161VerifyOptions['trust']>;
  }): Rfc3161Verdict | {
    readonly material: TrustMaterial;
    readonly chainChecked: boolean;
    readonly leafCertificatePem: string | undefined;
    readonly issuerCertificatePem: string | undefined;
  } {
    const { base, tstInfo, options, trust } = input;
    let material: TrustMaterial;
    let chainChecked = false;
    let leafCertificatePem: string | undefined;
    let issuerCertificatePem: string | undefined;
    if (trust.kind === 'chain') {
      chainChecked = true;
      const chain = Rfc3161CertificateChain.validate(
        trust,
        Rfc3161Checks.instantOf(tstInfo.genTime),
        tstInfo.policyOid,
      );
      if (!chain.ok || chain.leafKey === undefined || chain.leafFingerprint === undefined) {
        return Rfc3161Checks.draftOf({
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
              // Rfc3161CertificateChain 的 fail() 恒给 detail；`??` 只为类型收口。
              /* v8 ignore next 1 */
              detail: `TSA 证书链校验未通过：${String(chain.detail ?? `未知原因`)}`,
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
        return Rfc3161Checks.draftOf({
          ...base,
          status: 'untrusted',
          imprintMatched: true,
          signatureChecked: false,
          signatureVerified: false,
          signerFingerprint: undefined,
          problems: [
            {
              code: 'ANCHOR_UNTRUSTED',
              detail: `TSA 信任输入无法使用：${String(ErrorMessage.of(error))}——签名未验证`,
            },
          ],
        });
      }
    }
    return { material, chainChecked, leafCertificatePem, issuerCertificatePem };
  }
}
