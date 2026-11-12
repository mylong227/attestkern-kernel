/**
 * 审计包导出与**离线独立复核器**（M5 立信交付物 4）。
 *
 * 复核器纪律（全部来自本仓 provenanceIssuer 的诚实传统，AUDIT §4.6）：
 *  - **不访问签发方**：只看包内字节——重算 payloadHash、核对 seq 连续与前驱链接；
 *  - **不谎报签名**：调用方不给信任根 ⇒ `signatureChecked:false`（有签名也只是没查）；
 *  - **锚定是合规档必填**：`anchors` 空 ⇒ `anchored:false`，`compliant` 恒 false；
 *  - **不谎报锚定**（2026-11-08 审计 P2，随后由真实验签器收口）：`anchored` 只认
 *    `Rfc3161Verifier` 的 `verified` 结论（TSTInfo imprint 重算匹配 + CMS 签名在调用方
 *    TSA 信任输入下验证通过）；无信任输入 ⇒ `ANCHOR_UNTRUSTED`，畸形/不符 ⇒ 对应
 *    `ANCHOR_*` 问题码——「令牌字节包含载荷哈希」绝不再判锚定；
 *  - **空真值不是完好**（2026-11-08 审计 P1）：`receipts: []` ⇒ `ok:false` + `EMPTY_PACK`；
 *  - **查无依据如实申报**：`unproven[]` 带原因码，不静默跳过。
 *
 * 信任边界：`expected`（第三参）是**带外**承诺，必须来自复核方自己信任的通道
 * （发布公告 / 签名摘要 / 锚定令牌）。不提供时只能得到「结构与链自洽」的结论——
 * 线性链无法检出尾截断/尾改写（尾条没有下一条绑定它），签发方也可整体重写一份自洽的新历史。
 *
 * 零出网：本模块不 import 任何网络设施（`m5-no-network-in-verify`）。
 */
import { ErrorMessage } from '../util/errorMessage.ts';
import type {
  ActionReceipt,
} from '../../contracts/ports/receipts/actionReceipt.ts';
import type {
  AnchorVerificationStatus,
  AuditPack,
  AuditPackExpectation,
  AuditPackVerdict,
  ReceiptProblem,
  ReceiptProblemCode,
  ReceiptVerdict,
} from '../../contracts/ports/receipts/auditPack.ts';
import type {
  SignedReceiptSummary,
} from '../../contracts/ports/receipts/receiptSummary.ts';
import { Jcs } from './jcs.ts';
import { Ed25519PublicKey } from '../util/ed25519PublicKey.ts';
import { ReceiptChain } from './receiptChain.ts';
import { Shape } from '../util/shapeGuard.ts';
import { Rfc3161Verifier } from './anchors/rfc3161Verifier.ts';
import type {
  Rfc3161TrustInput,
} from './anchors/rfc3161Verifier.ts';
import { KernelTexts } from '../util/kernelTexts.ts';
import { JsonlLines } from '../util/jsonlLines.ts';
import { existsSync } from 'node:fs';

/** 流式复核结果（启动接管用；不保留逐条 verdict，内存有界）。 */
export interface AuditArchiveVerdict {
  readonly ok: boolean;
  readonly receiptCount: number;
  readonly tailHash: string;
  readonly problems: readonly ReceiptProblem[];
  /** 问题列表在达到上限后被截断（仍有问题 ⇒ 结论已是不通过）。 */
  readonly problemsTruncated: boolean;
}

/** 信任根：kid → 公钥材料（SPKI PEM 或 KeyObject）。复核方自带，签发方无权指定。 */
export type TrustStore = Readonly<Record<string, string | Uint8Array>>;

/** 单条回执复核的链内上下文（收成一个对象，避免参数膨胀）。 */
interface VerifyOneContext {
  /** 前驱哈希（创世传全零）。 */
  readonly previousHash: string;
  /** 期望序号。 */
  readonly expectedSeq: number;
  /** 回执签名信任根（可选）。 */
  readonly trustStore: TrustStore | undefined;
  /** TSA 信任输入（可选；不给则锚定只能到 `untrusted`）。 */
  readonly anchorTrust: Rfc3161TrustInput | undefined;
  /** 期望签发方（可选；给出时逐条核对载荷 issuerId——重贴标签检出）。 */
  readonly expectedIssuerId: string | undefined;
}

/** 单条回执内所有 anchor 的合并结论（私有，不进入契约面）。 */
interface AnchorOutcome {
  /** 是否全部锚都已验证（`anchored` 的唯一来源）。 */
  readonly verified: boolean;
  /** 是否全部锚的 imprint 都等于本回执载荷摘要（真实重算）。 */
  readonly containsDigest: boolean;
  /** 聚合状态（全 verified 才 verified，否则取首个未证明状态）。 */
  readonly status: AnchorVerificationStatus;
  /** 首个可读的 genTime（未解析到为 undefined）。 */
  readonly genTime: string | undefined;
  /** 首个可读的签名者指纹（无 TSA 信任输入为 undefined）。 */
  readonly signerFingerprint: string | undefined;
  /** 锚定问题（含 `ANCHOR_VERIFIED` 这类的正面记录）。 */
  readonly problems: readonly ReceiptProblem[];
  /** 未证明声明（`anchor:*`）。 */
  readonly unproven: readonly string[];
}

/** 审计包复核领域类（纯静态：零出网复核器的唯一实现）。 */
export class AuditPacks {
  private constructor() {}

  /** 回执签名形态（kid 指向复核方信任根；value 为 base64url）。 */
  private static readonly receiptSignatureShape = Shape.objectOf({
    alg: Shape.literal('EdDSA', 'ES256'),
    kid: Shape.isString,
    value: Shape.isString,
  });

  /** 锚定令牌形态（离线校验只核内嵌 payloadHash，见 verifyOne）。 */
  private static readonly receiptAnchorShape = Shape.objectOf({
    kind: Shape.literal('rfc3161', 'ots'),
    anchoredAt: Shape.isString,
    token: Shape.isString,
  });

  /** 回执信封形状（schema 即类型表；payload 其余字段由类型与 verifyOne 的语义复核承担）。 */
  private static readonly receiptShape = Shape.objectOf({
    payload: Shape.objectOf({
      seq: Shape.isInteger,
      previousReceiptHash: Shape.isString,
      receiptId: Shape.isString,
    }),
    signature: Shape.nullable(AuditPacks.receiptSignatureShape),
    anchors: Shape.arrayOf(AuditPacks.receiptAnchorShape),
  });

  /** 锚定类问题码：只压合规档（`compliant`），不翻结构层 `ok`。 */
  private static readonly ANCHOR_PROBLEM_CODES: ReadonlySet<ReceiptProblemCode> = new Set([
    'NOT_ANCHORED',
    'ANCHOR_MISMATCH',
    'ANCHOR_UNVERIFIED',
    'ANCHOR_MALFORMED',
    'ANCHOR_IMPRINT_MISMATCH',
    'ANCHOR_SIGNATURE_INVALID',
    'ANCHOR_UNTRUSTED',
    'ANCHOR_UNSUPPORTED_HASH',
    'ANCHOR_NONCE_MISMATCH',
    'ANCHOR_TIME_INVALID',
    'ANCHOR_REVOKED',
    'ANCHOR_VERIFIED',
  ]);

  /**
   * 回执信封的形状守卫（fail-closed：形状非法 ⇒ MALFORMED_PACK，不抛裸异常）。
   *
   * 复核器是公开 API、且工作台 `/api/audit/verify` 直接喂外部 JSON——裸解引用会把
   * 客户端错误变成 500。形状检查只做**结构**，语义仍由 verifyOne 判定。
   */
  private static isReceiptShape(value: unknown): value is ActionReceipt {
    return AuditPacks.receiptShape(value);
  }

  /**
   * 尝试把不可信载荷规范化；不可规范（NaN/Infinity/超深嵌套/循环…）时返回 undefined。
   *
   * 复核器是公开 API 且被工作台 `/api/audit/verify` 直接喂外部 JSON——`Jcs.serialize`
   * 对畸形值抛 `JcsError`，裸抛会穿透「形状守卫 → 语义复核」分层，把客户端错误变成 500。
   * 故此处把「能否规范化」收敛为可判定的布尔信号（2026-11-07 审计 P0）。
   *
   * @param value 待规范化的不可信值。
   * @returns 规范 JSON 文本；不可规范化时为 undefined。
   */
  private static canonicalOf(value: unknown): string | undefined {
    try {
      return Jcs.serialize(value);
    } catch {
      return undefined;
    }
  }

  /** 重算 payload 的 JCS 字节并比哈希；同时检查信封内 payload 是规范形态。 */
  private static recomputeHash(receipt: ActionReceipt): boolean {
    // 规范形态检查：重放 JCS→parse→JCS 必须不动（幂等 ⇒ 包内 payload 没有被非规范改写）。
    const canonical = AuditPacks.canonicalOf(receipt.payload);
    if (canonical === undefined) {
      return false;
    }
    try {
      const round: unknown = JSON.parse(canonical) as unknown;
      return AuditPacks.canonicalOf(round) === canonical;
    } catch {
      return false;
    }
  }

  /**
   * 复核一条回执（链内上下文由 verify 提供）。
   * @param receipt 回执。
   * @param context 前驱哈希、期望序号、回执/TSA 信任输入。
   * @returns 该条的 verdict + 追加问题。
   */
  private static verifyOne(
    receipt: ActionReceipt,
    context: VerifyOneContext,
  ): { verdict: ReceiptVerdict; problems: ReceiptProblem[] } {
    const problems: ReceiptProblem[] = [];
    const seq = receipt.payload.seq;
    const push = (code: ReceiptProblemCode, detail: string): void => {
      problems.push({ code, seq, detail });
    };

    // 1) seq 连续
    if (seq !== context.expectedSeq) {
      push('SEQ_GAP', KernelTexts.get('auditPack.verifyOne.text.1', { arg0: String(context.expectedSeq), arg1: String(seq) }));
    }
    // 1b) 签发方标签（2026-11-11 审计 P2：合法链重贴 issuer 标签此前判「结构完好」）
    if (context.expectedIssuerId !== undefined && receipt.payload.issuerId !== context.expectedIssuerId) {
      push(
        'ISSUER_MISMATCH',
        KernelTexts.get('auditPack.verifyOne.detail.2', {
          arg0: context.expectedIssuerId,
          arg1: String(receipt.payload.issuerId),
        }),
      );
    }
    // 2) 前驱链接
    const chainOk = receipt.payload.previousReceiptHash === context.previousHash;
    if (!chainOk) {
      push(
        'CHAIN_BREAK',
        KernelTexts.get('auditPack.verifyOne.text.2', { arg0: String(context.previousHash.slice(0, 12)), arg1: String(receipt.payload.previousReceiptHash.slice(0, 12)) }),
      );
    }
    // 3) 规范形态与哈希重算
    const isCanonical = AuditPacks.recomputeHash(receipt);
    if (!isCanonical) {
      push('NOT_CANONICAL', KernelTexts.get('auditPack.verifyOne.text.3'));
    }
    // 4) 签名（有信任根才查；没查绝不报 checked）
    let signatureChecked = false;
    let signatureValid: boolean | null = null;
    if (receipt.signature !== null) {
      // alg 字段必须与实际验签算法一致（2026-11-11 审计 P3）：验签恒走 Ed25519，
      // 声明 ES256 的信封不该被验过——算法标签不能形同虚设。
      if (receipt.signature.alg !== 'EdDSA') {
        signatureChecked = true;
        signatureValid = false;
        push('SIGNATURE_INVALID', KernelTexts.get('auditPack.verifyOne.text.7', { arg0: String(receipt.signature.alg) }));
      } else {
        const publicKey = context.trustStore?.[receipt.signature.kid];
        if (publicKey !== undefined) {
          signatureChecked = true;
          try {
            const valid = Ed25519PublicKey.verifyMaterial(
              Jcs.serialize(receipt.payload),
              receipt.signature.value,
              typeof publicKey === 'string' ? publicKey : Buffer.from(publicKey),
            );
            signatureValid = valid;
            if (!valid) push('SIGNATURE_INVALID', KernelTexts.get('auditPack.verifyOne.text.4', { arg0: String(receipt.signature.kid) }));
          } catch (error) {
            signatureValid = false;
            push(
              'SIGNATURE_INVALID',
              KernelTexts.get('auditPack.verifyOne.text.5', { arg0: String(ErrorMessage.of(error)) }),
            );
          }
        } else {
          signatureValid = null;
          problems.push({
            code: 'UNPROVEN_ORIGIN',
            seq,
            detail: KernelTexts.get('auditPack.verifyOne.detail.1', { arg0: String(receipt.signature.kid) }),
          });
        }
      }
    }
    // 5) 锚定（合规档必填）：交给 Rfc3161Verifier 真实解析并验签。
    // 2026-11-08 审计 P2 的后续（锚定 ≠ base64 子串包含）：
    //  - `anchorTokenContainsDigest` = 令牌 TSTInfo.messageImprint 是否等于本回执载荷摘要
    //    （真实重算；伪造/畸形令牌没有 imprint ⇒ false）；
    //  - `anchored` 只认「imprint 匹配 + CMS 签名在调用方 TSA 信任输入下验证通过」；
    //  - 锚定类问题码只压合规档，不翻结构层 `ok`（真回执可以没有可验证的锚）。
    const anchorOutcome = AuditPacks.verifyAnchors(receipt, seq, context.anchorTrust);
    problems.push(...anchorOutcome.problems);
    const unproven: string[] = [...anchorOutcome.unproven];
    if (receipt.signature === null) {
      unproven.push(KernelTexts.get('auditPack.verifyOne.text.6'));
    }

    const verdict: ReceiptVerdict = {
      seq,
      receiptId: receipt.payload.receiptId,
      chainOk: chainOk && isCanonical,
      signatureChecked,
      signatureValid,
      anchored: anchorOutcome.verified,
      anchorVerified: anchorOutcome.verified,
      anchorTokenContainsDigest: anchorOutcome.containsDigest,
      anchorStatus: anchorOutcome.status,
      ...(anchorOutcome.genTime !== undefined ? { anchorGenTime: anchorOutcome.genTime } : {}),
      ...(anchorOutcome.signerFingerprint !== undefined
        ? { anchorSignerFingerprint: anchorOutcome.signerFingerprint }
        : {}),
      unproven,
    };
    return { verdict, problems };
  }

  /**
   * 汇总一条回执的锚定验证结论（每个 anchor 都调用一次 `Rfc3161Verifier.verify`）。
   *
   * 口径：
   *  - 没有锚 ⇒ `ANCHOR_MISMATCH` 之外的 `NOT_ANCHORED`（合规档必填）；
   *  - 载荷不可规范化 ⇒ 无法重算 imprint，按 `malformed` 如实判不可验证（已另记 NOT_CANONICAL）；
   *  - 有多个锚时**全部**必须验证通过，`anchored` 才为 true（不挑一个 OK 的就放行）；
   *  - `ots` 等没有验签器的类型 ⇒ `ANCHOR_UNVERIFIED`（存在但未证明，绝不判锚定）。
   *
   * @param receipt 回执（只读 payload 与 anchors）。
   * @param seq 回执序号（问题码定位用）。
   * @param anchorTrust 可选的 TSA 信任输入。
   * @returns 聚合结论。
   */
  private static verifyAnchors(
    receipt: ActionReceipt,
    seq: number,
    anchorTrust: Rfc3161TrustInput | undefined,
  ): AnchorOutcome {
    const anchors = receipt.anchors;
    if (anchors.length === 0) {
      return {
        verified: false,
        containsDigest: false,
        status: 'none',
        genTime: undefined,
        signerFingerprint: undefined,
        problems: [
          {
            code: 'NOT_ANCHORED',
            seq,
            detail: KernelTexts.get('auditPack.verifyAnchors.detail.1'),
          },
        ],
        unproven: ['anchor:none'],
      };
    }
    const canonical = AuditPacks.canonicalOf(receipt.payload);
    if (canonical === undefined) {
      return {
        verified: false,
        containsDigest: false,
        status: 'malformed',
        genTime: undefined,
        signerFingerprint: undefined,
        problems: [
          {
            code: 'ANCHOR_MALFORMED',
            seq,
            detail: KernelTexts.get('auditPack.verifyAnchors.detail.2'),
          },
        ],
        unproven: [KernelTexts.get('auditPack.verifyAnchors.text.1')],
      };
    }
    const payload = Buffer.from(canonical, 'utf8');
    const problems: ReceiptProblem[] = [];
    const unproven: string[] = [];
    const statuses: AnchorVerificationStatus[] = [];
    const contains: boolean[] = [];
    const genTimes: string[] = [];
    const fingerprints: string[] = [];
    for (const [index, anchor] of anchors.entries()) {
      const label = anchors.length > 1 ? KernelTexts.get('auditPack.label.text.1', { arg0: String(index + 1) }) : KernelTexts.get('common.label.anchor');
      if (anchor.kind !== 'rfc3161') {
        statuses.push('unsupported');
        contains.push(false);
        problems.push({
          code: 'ANCHOR_UNVERIFIED',
          seq,
          detail: KernelTexts.get('auditPack.verifyAnchors.detail.3', { arg0: String(label), arg1: String(anchor.kind) }),
        });
        unproven.push(KernelTexts.get('auditPack.verifyAnchors.text.2', { arg0: String(anchor.kind) }));
        continue;
      }
      const verdict = Rfc3161Verifier.verify(
        anchor.token,
        payload,
        anchorTrust === undefined
          ? anchor.nonce === undefined
            ? {}
            : { expectedNonce: anchor.nonce }
          : { ...(anchor.nonce !== undefined ? { expectedNonce: anchor.nonce } : {}), trust: anchorTrust },
      );
      statuses.push(verdict.status);
      contains.push(verdict.imprintMatched);
      if (verdict.genTime !== undefined) genTimes.push(verdict.genTime);
      if (verdict.signerFingerprint !== undefined) fingerprints.push(verdict.signerFingerprint);
      for (const problem of verdict.problems) {
        problems.push({ code: problem.code, seq, detail: KernelTexts.get('auditPack.verifyAnchors.detail.1_2', { arg0: String(label), arg1: String(problem.detail) }) });
      }
      if (verdict.status !== 'verified') {
        unproven.push(`anchor:${verdict.status}(${verdict.statusName})`);
      }
    }
    const verified = statuses.length > 0 && statuses.every((status) => status === 'verified');
    const containsDigest = contains.length > 0 && contains.every((matched) => matched);
    const status = verified
      ? 'verified'
      : (statuses.find((entry) => entry !== 'verified') ?? 'malformed');
    const genTime = genTimes[0];
    const signerFingerprint = fingerprints[0];
    if (verified) {
      problems.push({
        code: 'ANCHOR_VERIFIED',
        seq,
        detail:
          KernelTexts.get('auditPack.verifyAnchors.detail.4') +
          (genTime !== undefined ? KernelTexts.get('auditPack.verifyAnchors.detail.2_2', { arg0: String(genTime) }) : '') +
          (signerFingerprint !== undefined ? KernelTexts.get('auditPack.verifyAnchors.detail.3_2', { arg0: String(signerFingerprint) }) : ''),
      });
    }
    return {
      verified,
      containsDigest,
      status,
      genTime,
      signerFingerprint,
      problems,
      unproven,
    };
  }

  /** 包级形状非法时的统一结论（ok/compliant 双 false，问题码可机读）。 */
  private static malformed(detail: string): AuditPackVerdict {
    return {
      ok: false,
      receiptCount: 0,
      compliant: false,
      signatureChecked: false,
      problems: [{ code: 'MALFORMED_PACK', seq: 0, detail }],
      verdicts: [],
    };
  }

  /**
   * 校验已签名摘要（对 `JCS(summary)` 的 Ed25519/ES256 签名）。
   * @param signed 已签名摘要。
   * @param trustStore 信任根（kid → 公钥）；缺省时签名只能标「未查」。
   * @param problems 问题收集器。
   * @returns 无返回值。
   */
  private static verifySummarySignature(
    signed: SignedReceiptSummary,
    trustStore: TrustStore | undefined,
    problems: ReceiptProblem[],
  ): void {
    const signature = signed.signature;
    const keyMaterial = trustStore?.[signature.kid];
    if (keyMaterial === undefined) {
      problems.push({
        code: 'UNPROVEN_ORIGIN',
        seq: 0,
        detail: KernelTexts.get('auditPack.verifySummarySignature.detail.1', { arg0: String(signature.kid) }),
      });
      return;
    }
    try {
      const valid = Ed25519PublicKey.verifyMaterial(
        Jcs.serialize(signed.summary),
        signature.value,
        typeof keyMaterial === 'string' ? keyMaterial : Buffer.from(keyMaterial),
      );
      if (!valid) {
        problems.push({
          code: 'SIGNATURE_INVALID',
          seq: 0,
          detail: KernelTexts.get('auditPack.verifySummarySignature.detail.2', { arg0: String(signature.kid) }),
        });
      }
    } catch (error) {
      problems.push({
        code: 'SIGNATURE_INVALID',
        seq: 0,
        detail: KernelTexts.get('auditPack.verifySummarySignature.detail.3', { arg0: String(ErrorMessage.of(error)) }),
      });
    }
  }

  /**
   * 离线复核一个审计包（零出网）。
   *
   * 信任边界（2026-11-08 审计 P1）：不给 `expected` 时只做**结构/链自洽**复核；
   * 尾条改写/尾截断、以及「整体重算后自洽的伪造包」都不可检出——那需要调用方从带外
   * 可信通道拿到的承诺（条数 + 尾哈希）或真实验签/锚定。
   *
   * @param pack 审计包。
   * @param trustStore 可选信任根（kid → 公钥）；给出时签名摘要会被真正验签。
   * @param expected 可选带外承诺：`{receiptCount, tailHash}` 或签发方产出的 `SignedReceiptSummary`。
   * @param anchorTrust 可选 TSA 信任输入（SPKI PEM 或证书 PEM，复核方带外提供）；
   *   给出时 RFC 3161 锚定会验 CMS 签名，缺省则锚定最多只能到 `ANCHOR_UNTRUSTED`。
   * @returns 整包结论（`compliant` = 链完整 + 全部锚定被验证 + 签名全部被检查且有效；空包恒 ok:false）。
   */
  public static verify(
    pack: AuditPack,
    trustStore?: TrustStore,
    expected?: AuditPackExpectation | SignedReceiptSummary,
    anchorTrust?: Rfc3161TrustInput,
  ): AuditPackVerdict {
    // 公开 API 的运行时兜底：TS 调用方受类型保护，JS/HTTP 调用方不受——形状非法必须 fail-closed。
    if (!Shape.isObject(pack) || !Array.isArray(pack.receipts)) {
      return AuditPacks.malformed(KernelTexts.get('auditPack.verify.result.1'));
    }
    const expectation: AuditPackExpectation | undefined =
      expected === undefined
        ? undefined
        : 'summary' in expected
          ? expected.summary
          : expected;
    const receipts = pack.receipts;
    const problems: ReceiptProblem[] = [];
    const verdicts: ReceiptVerdict[] = [];
    // 2026-11-08 审计 P1（空包真空合格）：`[].every(...)` 恒 true，旧实现因此把
    // `{receipts: []}` 判成 ok:true——「空真」被读成「完好」。空包没有任何可复核对象，
    // 必须机读为 EMPTY_PACK 的失败。
    if (receipts.length === 0) {
      problems.push({
        code: 'EMPTY_PACK',
        seq: 0,
        detail: KernelTexts.get('auditPack.verify.detail.1'),
      });
    }
    let previousHash = ReceiptChain.GENESIS;
    let tailHash = ReceiptChain.GENESIS;
    for (let i = 0; i < receipts.length; i++) {
      const receipt = receipts[i];
      if (!AuditPacks.isReceiptShape(receipt)) {
        problems.push({
          code: 'MALFORMED_PACK',
          seq: i + 1,
          detail: KernelTexts.get('auditPack.verify.detail.2', { arg0: String(i + 1) }),
        });
        continue;
      }
      const { verdict, problems: one } = AuditPacks.verifyOne(receipt, {
        previousHash,
        expectedSeq: i + 1,
        trustStore,
        anchorTrust,
        expectedIssuerId: pack.issuerId,
      });
      verdicts.push(verdict);
      problems.push(...one);
      // 载荷不可规范化时 verifyOne 已记 NOT_CANONICAL；保持 previousHash 不动，
      // 让后续条目必然 chain-break，而不是抛裸异常中断整包复核。
      if (AuditPacks.canonicalOf(receipt.payload) !== undefined) {
        tailHash = ReceiptChain.hashOf(receipt.payload);
        previousHash = tailHash;
      }
    }
    // 带外可信摘要：线性链自身无法检出尾条被改/被删（尾条没有下一条来绑定它）。
    if (expectation !== undefined) {
      if (expectation.issuerId !== undefined && pack.issuerId !== expectation.issuerId) {
        problems.push({
          code: 'EXPECTED_MISMATCH',
          seq: 0,
          detail: KernelTexts.get('auditPack.verify.detail.3', { arg0: String(expectation.issuerId), arg1: String(pack.issuerId) }),
        });
      }
      if (receipts.length !== expectation.receiptCount) {
        problems.push({
          code: 'EXPECTED_MISMATCH',
          seq: 0,
          detail: KernelTexts.get('auditPack.verify.detail.4', { arg0: String(expectation.receiptCount), arg1: String(receipts.length) }),
        });
      }
      if (tailHash !== expectation.tailHash) {
        problems.push({
          code: 'EXPECTED_MISMATCH',
          seq: 0,
          detail: KernelTexts.get('auditPack.verify.detail.5', { arg0: String(expectation.tailHash.slice(0, 12)), arg1: String(tailHash.slice(0, 12)) }),
        });
      }
    }
    if (expected !== undefined && 'summary' in expected) {
      AuditPacks.verifySummarySignature(expected, trustStore, problems);
    }
    const chainOkAll = verdicts.every((v) => v.chainOk);
    // `anchored` 只认 Rfc3161Verifier 的 verified 结论（imprint + CMS 签名都过）；
    // 没有 TSA 信任输入 / 令牌畸形 / 签名不符都令其为 false。
    const anchoredAll = receipts.length > 0 && verdicts.length === receipts.length && verdicts.every((v) => v.anchored);
    const signedAll = verdicts.length > 0 && verdicts.every((v) => v.signatureChecked && v.signatureValid === true);
    // 问题分两层：结构类（链/哈希/验签/形状）决定 ok；合规档类（锚定/来源未证明）只压 compliant——
    // 一条「链完整但没锚定」的包是**真包**（ok），只是不满足合规档。
    const structural = problems.filter(
      (p) => !AuditPacks.ANCHOR_PROBLEM_CODES.has(p.code) && p.code !== 'UNPROVEN_ORIGIN',
    );
    // ANCHOR_VERIFIED 是正面的机读记录，不是「待修问题」——不参与 compliant 的阻塞判断。
    const blocking = problems.filter((p) => p.code !== 'ANCHOR_VERIFIED');
    return {
      ok: structural.length === 0 && chainOkAll,
      receiptCount: receipts.length,
      compliant: blocking.length === 0 && chainOkAll && anchoredAll && signedAll,
      signatureChecked: verdicts.length > 0 && verdicts.every((v) => v.signatureChecked),
      problems,
      verdicts,
    };
  }

  /**
   * 流式复核一个回执存档文件（启动接管用，内存不随链长增长）。
   *
   * 与 {@link verify} 共用同一份 `verifyOne` / 规范化 / 摘要验签实现；差别只是
   * 逐行读取并且**不保留逐条 verdict**（启动只需要 ok/问题码/条数/尾哈希）。
   * @param path 回执 JSONL 路径。
   * @param issuerId 期望 issuer（与包级承诺同口径）。
   * @param trustStore 可选信任根。
   * @param expected 可选带外承诺。
   * @param anchorTrust 可选 TSA 信任输入。
   * @returns 流式复核结论（问题列表最多 500 条，超出置 truncated）。
   */
  public static verifyFile(
    path: string,
    issuerId: string,
    trustStore?: TrustStore,
    expected?: AuditPackExpectation | SignedReceiptSummary,
    anchorTrust?: Rfc3161TrustInput,
  ): AuditArchiveVerdict {
    const MAX_PROBLEMS = 500;
    const expectation: AuditPackExpectation | undefined =
      expected === undefined ? undefined : 'summary' in expected ? expected.summary : expected;
    const problems: ReceiptProblem[] = [];
    let truncated = false;
    const push = (problem: ReceiptProblem): void => {
      if (problems.length < MAX_PROBLEMS) problems.push(problem);
      else truncated = true;
    };
    if (!existsSync(path)) {
      return {
        ok: false,
        receiptCount: 0,
        tailHash: ReceiptChain.GENESIS,
        problems: [{ code: 'EMPTY_PACK', seq: 0, detail: KernelTexts.get('auditPack.verify.detail.1') }],
        problemsTruncated: false,
      };
    }
    let previousHash = ReceiptChain.GENESIS;
    let tailHash = ReceiptChain.GENESIS;
    let count = 0;
    let chainOkAll = true;
    let anchoredAll = true;
    let verdictCount = 0;
    try {
      JsonlLines.forEach(path, (raw) => {
        if (raw.trim() === '') return;
        count += 1;
        let receipt: unknown;
        try {
          receipt = JSON.parse(raw);
        } catch {
          chainOkAll = false;
          push({
            code: 'MALFORMED_PACK',
            seq: count,
            detail: KernelTexts.get('auditPack.verify.detail.2', { arg0: String(count) }),
          });
          return;
        }
        if (!AuditPacks.isReceiptShape(receipt)) {
          chainOkAll = false;
          push({
            code: 'MALFORMED_PACK',
            seq: count,
            detail: KernelTexts.get('auditPack.verify.detail.2', { arg0: String(count) }),
          });
          return;
        }
        const one = AuditPacks.verifyOne(receipt, {
          previousHash,
          expectedSeq: count,
          trustStore,
          anchorTrust,
          expectedIssuerId: issuerId,
        });
        one.problems.forEach(push);
        verdictCount += 1;
        chainOkAll = chainOkAll && one.verdict.chainOk;
        anchoredAll = anchoredAll && one.verdict.anchored;
        if (AuditPacks.canonicalOf(receipt.payload) !== undefined) {
          tailHash = ReceiptChain.hashOf(receipt.payload);
          previousHash = tailHash;
        }
      });
    } catch (error) {
      chainOkAll = false;
      push({
        code: 'MALFORMED_PACK',
        seq: count + 1,
        detail: KernelTexts.get('auditPack.verify.detail.2', { arg0: String(count + 1) }) + ' ' + ErrorMessage.of(error),
      });
    }
    if (count === 0) {
      push({ code: 'EMPTY_PACK', seq: 0, detail: KernelTexts.get('auditPack.verify.detail.1') });
    }
    if (expectation !== undefined) {
      if (expectation.issuerId !== undefined && issuerId !== expectation.issuerId) {
        push({
          code: 'EXPECTED_MISMATCH',
          seq: 0,
          detail: KernelTexts.get('auditPack.verify.detail.3', { arg0: String(expectation.issuerId), arg1: issuerId }),
        });
      }
      if (count !== expectation.receiptCount) {
        push({
          code: 'EXPECTED_MISMATCH',
          seq: 0,
          detail: KernelTexts.get('auditPack.verify.detail.4', { arg0: String(expectation.receiptCount), arg1: String(count) }),
        });
      }
      if (tailHash !== expectation.tailHash) {
        push({
          code: 'EXPECTED_MISMATCH',
          seq: 0,
          detail: KernelTexts.get('auditPack.verify.detail.5', { arg0: String(expectation.tailHash.slice(0, 12)), arg1: String(tailHash.slice(0, 12)) }),
        });
      }
    }
    if (expected !== undefined && 'summary' in expected) {
      AuditPacks.verifySummarySignature(expected, trustStore, problems);
    }
    const structural = problems.filter(
      (problem) => !AuditPacks.ANCHOR_PROBLEM_CODES.has(problem.code) && problem.code !== 'UNPROVEN_ORIGIN',
    );
    // anchoredAll 只影响 compliant；启动只关心 ok（结构 + 链 + 验签）。
    void anchoredAll;
    void verdictCount;
    return {
      ok: structural.length === 0 && chainOkAll,
      receiptCount: count,
      tailHash,
      problems,
      problemsTruncated: truncated,
    };
  }
}
