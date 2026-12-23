import type { ActionReceipt } from "../../../contracts/ports/receipts/actionReceipt.ts";
import type { AuditBundle, AuditBundleProblem, AuditBundleProblemCode, AuditBundleSession, AuditBundleVerdict } from '../../../contracts/ports/receipts/auditBundle.ts';
import type { SignedAuditBundle } from '../../../contracts/ports/receipts/auditBundle/signedAuditBundle.ts';
import type { ExecutionGraph } from "../../../contracts/ports/receipts/executionGraph.ts";
import type { SignedExecutionGraph } from '../../../contracts/ports/receipts/executionGraph/signedExecutionGraph.ts';
import type { AuditPack } from "../../../contracts/ports/receipts/auditPack.ts";
import type { ExecutionCertificate } from '../../../contracts/ports/receipts/executionCertificate.ts';
import type { SignedExecutionCertificate } from '../../../contracts/ports/receipts/executionCertificate/signedExecutionCertificate.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import type { Rfc3161TrustInput } from "../anchors/rfc3161Verifier.ts";
import type { AuditBundleExpectation } from "../auditBundle/auditBundleExpectation.ts";
import type { BuildAuditBundleOptions } from "../auditBundle/buildAuditBundleOptions.ts";
import type { VerifyAuditBundleOptions } from "../auditBundle/verifyAuditBundleOptions.ts";
import type { TrustStore } from '../auditPack/trustStore.ts';
import { AuditPacks } from '../auditPack/auditPacks.ts';
import { EnvelopeSignature } from "../envelopeSignature.ts";
import { ExecutionCertificates } from '../executionCertificate/executionCertificates.ts';
import { ExecutionGraphs } from '../executionGraph/executionGraphs.ts';
import { ReceiptChain, type ReceiptSigner } from "../receiptChain.ts";
import { EvidenceVerifier } from '../evidence/evidenceVerifier.ts';
import { AuditEvidenceComposer } from '../evidence/auditEvidenceComposer.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/** 审计包领域类（公开静态入口复用默认服务，时钟与回执复核器可按实例注入）。 */
export class AuditBundles {
  private readonly packs: Pick<typeof AuditPacks, 'verify'>;
  private readonly now: () => Date;

  public constructor(packs: Pick<typeof AuditPacks, 'verify'> = AuditPacks, now: () => Date = () => new Date()) {
    this.packs = packs;
    this.now = now;
  }

  /** 回执信封形状（只核绑定用到的字段；链语义由 `AuditPacks.verify` 判）。 */
  private static readonly receiptShape = Shape.objectOf({
    payload: Shape.objectOf({
      issuerId: Shape.isString,
      seq: Shape.isInteger,
      receiptId: Shape.isString,
      previousReceiptHash: Shape.isString,
    }),
    signature: Shape.optional(Shape.nullable(Shape.isObject)),
    anchors: Shape.optional(Shape.arrayOf(Shape.isObject)),
  });

  /**
   * 审计包形状（schema 即类型表；结构与判定的对齐由 M16 契约判据钉死）。
   *
   * R4/p04-3：嵌套材料逐层守卫。旧形状只核 `{version,exportedAt,sessions}`，于是
   * `sessions[].receipts=[{}]`（`payload` 缺失）会在 `receiptBindingOf` 抛裸 TypeError、
   * `graph` 畸形会在 `verifyGraph` 的 `.map` 抛错——公开复核器必须回机读码，不能把客户端
   * 输入错误变成异常（`scripts/verifyBundle.ts` 明确依赖「入参形状由 verify 自身 fail-closed」）。
   * 深一层的语义（链结构/签名/锚定）仍由各校验器判定，这里只做**结构**。
   */
  private static readonly bundleShape = Shape.objectOf({
    version: Shape.literal(1),
    exportedAt: Shape.isString,
    sessions: Shape.arrayOf(
      Shape.objectOf({
        sessionId: Shape.isString,
        events: Shape.arrayOf(Shape.isObject),
        certificate: Shape.isObject,
        receipts: Shape.optional(Shape.arrayOf(AuditBundles.receiptShape)),
      }),
    ),
    graph: Shape.optional(Shape.isObject),
    receipts: Shape.optional(Shape.arrayOf(AuditBundles.receiptShape)),
    reliability: Shape.optional(Shape.isObject),
    evidence: Shape.optional(Shape.isObject),
  });

  /** 整包签名块形状（`ReceiptSignature`：alg/kid/value 必填，version 可选）。 */
  private static readonly envelopeShape = Shape.objectOf({
    alg: Shape.literal('EdDSA', 'ES256'),
    kid: Shape.isString,
    value: Shape.isString,
    version: Shape.optional(Shape.literal(1, 2)),
  });

  /** 形状守卫。 */
  private static isBundleShape(value: unknown): value is AuditBundle {
    return AuditBundles.bundleShape(value);
  }

  /** 信封形态判别（`bundle` 键存在即按已签名信封处理）。 */
  private static hasEnvelopeShape(value: unknown): boolean {
    return Shape.isObject(value) && Object.hasOwn(value, 'bundle');
  }

  /** 整包签名块形状守卫。 */
  private static isEnvelopeShape(value: unknown): boolean {
    return AuditBundles.envelopeShape(value);
  }

  /**
   * 只表示「未证明」、不翻 `ok` 的问题码（2026-11-08 审计 P1）。
   *
   * 与其他问题码分开的理由：`ok` 回答的是「结构与链是否自洽」，而「有没有带外承诺/
   * 被验证的签名」是**证据强度**问题——如实标注，但不把「未签名」谎报成「被篡改」。
   */
  private static readonly NON_STRUCTURAL_CODES: ReadonlySet<AuditBundleProblemCode> = new Set([
    'COMMITMENT_UNVERIFIED',
  ]);

  /** 证书签名材料形态（`SignedExecutionCertificate.signature`）。 */
  private static readonly certificateSignatureShape = Shape.objectOf({
    alg: Shape.literal('EdDSA', 'ES256'),
    kid: Shape.isString,
    value: Shape.isString,
  });

  /** 已签名证书信封形态（`{certificate, signature}`）。 */
  private static readonly signedCertificateShape = Shape.objectOf({
    certificate: Shape.isObject,
    signature: AuditBundles.certificateSignatureShape,
  });

  /**
   * 取证书与可选签名信封。
   *
   * 2026-11-08 审计 P1：`AuditBundleSession.certificate` 的契约类型是**裸**证书，但外部
   * 嵌入方可传入 `{certificate, signature}`（`ExecutionCertificates.sign` 的产物）。旧复核器
   * 只把裸证书交给 `ExecutionCertificates.verify`，于是证书签名**从未被检查**——包内一切
   * 「自洽」都可被重算。这里识别封装形态，并把整份信封（含签名）交给验证器。
   *
   * @param value 会话携带的证书（裸证书或已签名信封）。
   * @returns 裸证书 + 可选签名信封。
   */
  private static certificateMaterialOf(value: ExecutionCertificate): {
    readonly certificate: ExecutionCertificate;
    readonly signed?: SignedExecutionCertificate | undefined;
  } {
    if (AuditBundles.signedCertificateShape(value)) {
      return {
        certificate: value.certificate as unknown as ExecutionCertificate,
        signed: value as unknown as SignedExecutionCertificate,
      };
    }
    return { certificate: value };
  }

  /** 从回执链推导证书绑定。 */
  private static receiptBindingOf(
    receipts: readonly ActionReceipt[] | undefined,
  ): { issuerId: string; receiptCount: number; tailHash: string } | undefined {
    if (receipts === undefined || receipts.length === 0) return undefined;
    const first = receipts[0]!;
    const last = receipts.at(-1)!;
    return {
      issuerId: first.payload.issuerId,
      receiptCount: receipts.length,
      tailHash: ReceiptChain.hashOf(last.payload),
    };
  }

  /**
   * 构建审计包。
   * @param options runs/graph/时间。
   * @returns 未签名审计包。
   */
  public static build(options: BuildAuditBundleOptions): AuditBundle {
    return defaultBundles.build(options);
  }

  public build(options: BuildAuditBundleOptions): AuditBundle {
    const sessions: AuditBundleSession[] = options.runs.map((run) => {
      const receipt = AuditBundles.receiptBindingOf(run.receipts);
      const certificate =
        run.certificate ??
        ExecutionCertificates.build({
          events: run.events,
          ...(receipt !== undefined ? { receipt } : {}),
          issuedAt: options.exportedAt ?? this.now().toISOString(),
        });
      if (receipt !== undefined && certificate.receipt === undefined) {
        throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
          `会话 ${String(certificate.sessionId)} 带回了回执链，但证书没有绑定链尾——` +
            `请用 ExecutionCertificates.build({receipt}) 重建证书，或不要传 certificate`,
        );
      }
      return {
        sessionId: certificate.sessionId,
        events: run.events,
        certificate,
        ...(run.receipts !== undefined ? { receipts: run.receipts } : {}),
      };
    });
    return {
      version: 1,
      exportedAt: options.exportedAt ?? this.now().toISOString(),
      sessions,
      ...(options.graph !== undefined ? { graph: options.graph } : {}),
      ...(options.receipts !== undefined ? { receipts: options.receipts } : {}),
      ...(options.reliability !== undefined ? { reliability: options.reliability } : {}),
      ...(options.evidence !== undefined ? { evidence: options.evidence } : {}),
    };
  }

  /**
   * 给审计包签名（对 `JCS(bundle)` 裸字节）。
   * @param bundle 审计包。
   * @param signer 签名器。
   * @returns 已签名审计包。
   */
  public static async sign(bundle: AuditBundle, signer: ReceiptSigner): Promise<SignedAuditBundle> {
    return { bundle, signature: await EnvelopeSignature.sign(bundle, signer) };
  }

  /** 审计包内容摘要（hex；供外部锚定/公告）。 */
  public static digest(bundle: AuditBundle): string {
    return EnvelopeSignature.digest(bundle);
  }

  /**
   * 离线复核审计包（事件证书 → 回执链 → 执行图 → 整包签名）。
   *
   * 信任边界（2026-11-08 审计 P1）：`options.expected` 是**带外**承诺——只有它来自复核方
   * 自己信任的通道时，才能检出「截断事件/回执后重算证书」的自洽伪造；不给它时只做结构复核，
   * 结论里会带 `COMMITMENT_UNVERIFIED` 且 `signatureChecked:false`（不谎称完好）。
   *
   * @param signed 已签名包（或未签名包）。
   * @param options 信任根与可选带外承诺。
   * @returns 复核结论（空包恒 ok:false；签名未验/承诺未核对如实标注）。
   */
  public static verify(
    signed: SignedAuditBundle | AuditBundle,
    options: VerifyAuditBundleOptions = {},
  ): AuditBundleVerdict {
    return defaultBundles.verify(signed, options);
  }

  public verify(signed: SignedAuditBundle | AuditBundle, options: VerifyAuditBundleOptions = {}): AuditBundleVerdict {
    if (typeof signed !== 'object' || signed === null) {
      return {
        ok: false,
        problems: [{ code: 'MALFORMED_BUNDLE', detail: `审计包形状非法（不是对象）` }],
        signatureChecked: false,
        commitmentChecked: false,
      };
    }
    // R4/p04-3：信封形态只判一次；信封里 `signature` 畸形（null/缺 kid）不得走后续
    // `signature.kid` 裸解引用。
    const envelope = AuditBundles.hasEnvelopeShape(signed) ? (signed as SignedAuditBundle) : undefined;
    const bundle = envelope !== undefined ? envelope.bundle : (signed as AuditBundle);
    const problems: AuditBundleProblem[] = [];
    if (!AuditBundles.isBundleShape(bundle)) {
      return {
        ok: false,
        problems: [{ code: 'MALFORMED_BUNDLE', detail: `审计包形状非法` }],
        signatureChecked: false,
        commitmentChecked: false,
      };
    }
    if (envelope !== undefined && !AuditBundles.isEnvelopeShape(envelope.signature)) {
      return {
        ok: false,
        problems: [{ code: 'MALFORMED_BUNDLE', detail: `审计包签名块形状非法（alg/kid/value 缺失或类型不符）` }],
        signatureChecked: false,
        commitmentChecked: false,
      };
    }
    // 2026-11-08 审计 P1（空包真空合格）：sessions 为空时旧实现 problems 为空 ⇒ ok:true。
    // 没有任何会话/事件/证书可复核的对象不得判 ok，机读为 EMPTY_BUNDLE。
    if (bundle.sessions.length === 0) {
      problems.push({
        code: 'EMPTY_BUNDLE',
        detail: `审计包 sessions 为空：没有任何可复核会话，空真值不得判 ok`,
      });
    }
    if (bundle.evidence === undefined && options.requireEvidence === true) {
      problems.push({
        code: 'EVIDENCE_MISSING',
        detail: `严格证据策略要求 in-toto/DSSE 证据信封，但审计包未携带`,
      });
    } else if (bundle.evidence !== undefined) {
      const policy = options.evidencePolicy ?? { requireAnchor: true, trustedSigners: [] };
      const evidenceVerdict = options.verifyEvidence !== undefined
        ? EvidenceVerifier.verify(bundle.evidence, options.verifyEvidence, policy, options.verifyEvidenceAnchor)
        : options.evidenceTrustStore !== undefined
          ? EvidenceVerifier.verifyEd25519(
              bundle.evidence,
              options.evidenceTrustStore,
              policy,
              options.verifyEvidenceAnchor,
            )
          : EvidenceVerifier.verify(bundle.evidence, () => false, policy, options.verifyEvidenceAnchor);
      if (!evidenceVerdict.valid) {
        problems.push({
          code: 'EVIDENCE_INVALID',
          detail: `证据信封复核失败：${evidenceVerdict.reasons.join(',')}`,
        });
      } else if (!AuditEvidenceComposer.matches(bundle, bundle.evidence)) {
        problems.push({
          code: 'EVIDENCE_INVALID',
          detail: `证据信封未绑定当前审计包核心摘要（换包/主体摘要不一致）`,
        });
      }
    }
    const seen = new Set<string>();
    let certificateClaims = 0;
    let certificateChecked = 0;
    for (const session of bundle.sessions) {
      if (seen.has(session.sessionId)) {
        problems.push({ code: 'DUPLICATE_SESSION', detail: `重复会话：${String(session.sessionId)}` });
        continue;
      }
      seen.add(session.sessionId);
      const outcome = this.verifySession(session, bundle, options, problems);
      certificateClaims += outcome.claims;
      certificateChecked += outcome.checked;
    }
    this.verifyGlobalReceipts(bundle, options.trustStore, options.anchorTrust, problems);
    const graph = AuditBundles.verifyGraph(bundle, seen, options.trustStore, problems);
    let envelopeClaims = 0;
    let envelopeChecked = 0;
    if (envelope !== undefined) {
      envelopeClaims = 1;
      if (options.trustStore?.[envelope.signature.kid] !== undefined) {
        envelopeChecked = 1;
      }
      const verdict = EnvelopeSignature.verify(bundle, envelope.signature, options.trustStore);
      if (!verdict.ok) {
        problems.push({ code: verdict.code, detail: `审计包${String(verdict.detail)}` });
      }
    }
    // R4/p02-4：图签名与包/证书签名同口径计入 `signatureChecked`——「图验过」不能被
    // 包级汇总吞掉（否则签名图与未签名图在结论上不可区分）。
    const claims = certificateClaims + envelopeClaims + graph.claims;
    const checked = certificateChecked + envelopeChecked + graph.checked;
    const signatureChecked = claims > 0 && checked === claims;
    const commitmentChecked = AuditBundles.verifyCommitment(
      bundle,
      options.expected,
      signatureChecked,
      problems,
    );
    // `COMMITMENT_UNVERIFIED` 属「未证明」层（不翻 ok），其余问题都翻（含 UNPROVEN_ORIGIN：
    // 包声称签名但没有信任根 ⇒ 不 ok，绝不让「未证明来源」冒充通过）。
    const ok = problems.every((problem) => AuditBundles.NON_STRUCTURAL_CODES.has(problem.code));
    return { ok, problems, signatureChecked, commitmentChecked };
  }

  /**
   * 用带外承诺核对回执/事件（2026-11-08 审计 P1）。
   *
   * @param bundle 审计包。
   * @param expected 调用方带外承诺（可缺省）。
   * @param signatureChecked 是否已有被验证的签名（有签名时承诺非必需）。
   * @param problems 问题收集器。
   * @returns 是否真的核对过承诺（`commitmentChecked`）。
   */
  private static verifyCommitment(
    bundle: AuditBundle,
    expected: AuditBundleExpectation | undefined,
    signatureChecked: boolean,
    problems: AuditBundleProblem[],
  ): boolean {
    const hasClaim =
      expected !== undefined &&
      (expected.receiptCount !== undefined ||
        expected.tailHash !== undefined ||
        expected.sessionEventCounts !== undefined);
    if (!hasClaim) {
      // 没有签名、也没有带外承诺 ⇒ 只能声明「结构自洽」，绝不冒充「完好」。
      if (!signatureChecked) {
        problems.push({
          code: 'COMMITMENT_UNVERIFIED',
          detail:
            `未提供带外承诺（expected）且没有任何被验证的签名：本次只完成结构/链自洽复核——` +
            `尾条改写、尾截断与「截断后重算证书」的整体重写都不可检出（ok:true 仅表示结构自洽）`,
        });
      }
      return false;
    }
    const receipts = bundle.receipts ?? [];
    if (expected.receiptCount !== undefined && receipts.length !== expected.receiptCount) {
      problems.push({
        code: 'COMMITMENT_MISMATCH',
        detail: `回执条数与带外承诺不符：承诺 ${String(expected.receiptCount)}，实际 ${String(receipts.length)}（尾截断/追加）`,
      });
    }
    const actualTail =
      receipts.length === 0
        ? ReceiptChain.GENESIS
        : ReceiptChain.hashOf(receipts.at(-1)!.payload);
    if (expected.tailHash !== undefined && actualTail !== expected.tailHash) {
      problems.push({
        code: 'COMMITMENT_MISMATCH',
        detail: `尾条 payloadHash 与带外承诺不符：承诺 ${String(expected.tailHash.slice(0, 12))}…，实际 ${String(actualTail.slice(0, 12))}…（尾条被改）`,
      });
    }
    if (expected.sessionEventCounts !== undefined) {
      const committed = Object.entries(expected.sessionEventCounts);
      if (committed.length !== bundle.sessions.length) {
        problems.push({
          code: 'COMMITMENT_MISMATCH',
          detail: `会话集合与带外承诺不符：承诺 ${String(committed.length)} 个会话，实际 ${String(bundle.sessions.length)} 个`,
        });
      }
      for (const [sessionId, count] of committed) {
        const session = bundle.sessions.find((entry) => entry.sessionId === sessionId);
        if (session === undefined) {
          problems.push({
            code: 'COMMITMENT_MISMATCH',
            detail: `承诺中的会话 ${String(sessionId)} 不在包内（会话被删除/改名）`,
          });
          continue;
        }
        if (session.events.length !== count) {
          problems.push({
            code: 'COMMITMENT_MISMATCH',
            detail: `会话 ${String(sessionId)} 事件条数与带外承诺不符：承诺 ${String(count)}，实际 ${String(session.events.length)}（事件被截断/追加）`,
          });
        }
      }
    }
    return true;
  }

  /**
   * 单会话复核：事件↔证书 + 会话内回执链 + 全局链前缀绑定。
   *
   * 2026-11-08 审计 P1：证书签名材料（若有）现在会交给
   * `ExecutionCertificates.verify(events, signedWrapper, { trustStore })` **真正验签**；
   * 返回签名声明的计数，供整包结论如实标注 `signatureChecked`。
   *
   * @returns 证书签名声明数与被真正检查数（`claims`/`checked`）。
   */
  private verifySession(
    session: AuditBundleSession,
    bundle: AuditBundle,
    options: VerifyAuditBundleOptions,
    problems: AuditBundleProblem[],
  ): { claims: number; checked: number } {
    if (session.events.some((event) => event.sessionId !== session.sessionId)) {
      problems.push({
        code: 'SESSION_MISMATCH',
        detail: `会话 ${String(session.sessionId)} 的事件流含其它会话事件`,
      });
    }
    const material = AuditBundles.certificateMaterialOf(session.certificate);
    const certificate = material.certificate;
    const certificateVerdict = ExecutionCertificates.verify(
      session.events,
      material.signed ?? certificate,
      { trustStore: options.trustStore },
    );
    if (!certificateVerdict.ok) {
      const unproven = certificateVerdict.problems.filter(
        (problem) => problem.code === 'UNPROVEN_ORIGIN',
      );
      const structural = certificateVerdict.problems.filter(
        (problem) => problem.code !== 'UNPROVEN_ORIGIN',
      );
      if (unproven.length > 0) {
        // 包内声称证书签名，但信任根没有对应 kid ⇒ 来源未证明，整包不 ok（2026-11-08）。
        problems.push({
          code: 'UNPROVEN_ORIGIN',
          detail: `会话 ${String(session.sessionId)} 证书签名存在但信任根缺公钥——来源未证明`,
        });
      }
      if (structural.length > 0) {
        problems.push({
          code: 'CERTIFICATE_INVALID',
          detail: `会话 ${String(session.sessionId)} 证书复核失败：${String(structural
            .map((problem) => problem.code)
            .join(','))}`,
        });
      }
    }
    if (session.receipts !== undefined) {
      this.verifySessionReceipts(
        session.sessionId,
        certificate,
        session.receipts,
        bundle.exportedAt,
        options.trustStore,
        options.anchorTrust,
        problems,
      );
    } else if (certificate.receipt !== undefined && bundle.receipts === undefined) {
      // 2026-12-12 CR4：证书里带着回执链尾承诺（issuerId/receiptCount/tailHash），
      // 而会话与包级都没带任何回执链 ⇒ 这条承诺**没有被核对**。旧实现两处都跳过，
      // 整包仍判 ok（披露包对同一形状是硬失败：`.disclosurePacks` 的「绑定不可核对」）。
      problems.push({
        code: 'RECEIPT_BINDING_MISMATCH',
        detail:
          `会话 ${String(session.sessionId)} 的证书绑定了回执链（${String(certificate.receipt.issuerId)} ` +
          `× ${String(certificate.receipt.receiptCount)}），但包内既无会话回执也无全局回执——绑定不可核对`,
      });
    }
    // 包级全局链：证书绑定的是「签发时的链尾前缀」，按 count 取链中回执比对。
    AuditBundles.verifyGlobalBinding(session.sessionId, certificate, bundle.receipts, problems);
    const signed = material.signed;
    if (signed === undefined) {
      return { claims: 0, checked: 0 };
    }
    const checked = options.trustStore?.[signed.signature.kid] !== undefined ? 1 : 0;
    return { claims: 1, checked };
  }

  /** 会话内回执链：绑定一致性 + 包级复核（含验签）。 */
  private verifySessionReceipts(
    sessionId: string,
    certificate: ExecutionCertificate,
    receipts: readonly ActionReceipt[],
    exportedAt: string,
    trustStore: TrustStore | undefined,
    anchorTrust: Rfc3161TrustInput | undefined,
    problems: AuditBundleProblem[],
  ): void {
    const binding = AuditBundles.receiptBindingOf(receipts);
    if (binding === undefined || certificate.receipt === undefined) {
      problems.push({
        code: 'RECEIPT_BINDING_MISMATCH',
        detail: `会话 ${String(sessionId)} 带回执但证书未绑定链尾`,
      });
    } else if (
      binding.issuerId !== certificate.receipt.issuerId ||
      binding.receiptCount !== certificate.receipt.receiptCount ||
      binding.tailHash !== certificate.receipt.tailHash
    ) {
      problems.push({
        code: 'RECEIPT_BINDING_MISMATCH',
        detail: `会话 ${String(sessionId)} 的回执链尾与证书绑定不一致`,
      });
    }
    const pack: AuditPack = {
      issuerId: binding?.issuerId ?? certificate.receipt?.issuerId ?? 'unknown',
      exportedAt,
      receipts,
    };
    const receiptVerdict = this.packs.verify(
      pack,
      trustStore,
      binding !== undefined ? binding : undefined,
      anchorTrust,
    );
    if (!receiptVerdict.ok) {
      problems.push({
        code: 'RECEIPTS_INVALID',
        detail: `会话 ${String(sessionId)} 回执链复核失败：${String(receiptVerdict.problems
          .map((problem) => problem.code)
          .join(','))}`,
      });
    }
  }

  /** 全局链绑定：证书的「签发时链尾前缀」在全局链中的位置比对。 */
  private static verifyGlobalBinding(
    sessionId: string,
    certificate: ExecutionCertificate,
    globalReceipts: readonly ActionReceipt[] | undefined,
    problems: AuditBundleProblem[],
  ): void {
    const bound = certificate.receipt;
    if (bound === undefined || globalReceipts === undefined) return;
    const chain = globalReceipts;
    if (bound.receiptCount < 0 || bound.receiptCount > chain.length) {
      problems.push({
        code: 'RECEIPT_BINDING_MISMATCH',
        detail: `会话 ${String(sessionId)} 的证书绑定条数 ${String(bound.receiptCount)} 超出全局链长度 ${String(chain.length)}`,
      });
    } else if (bound.receiptCount === 0) {
      if (chain.length !== 0) {
        problems.push({
          code: 'RECEIPT_BINDING_MISMATCH',
          detail: `会话 ${String(sessionId)} 的证书绑定空链，但全局链有 ${String(chain.length)} 条`,
        });
      }
    } else {
      const atCount = chain[bound.receiptCount - 1]!;
      if (
        atCount.payload.issuerId !== bound.issuerId ||
        ReceiptChain.hashOf(atCount.payload) !== bound.tailHash
      ) {
        problems.push({
          code: 'RECEIPT_BINDING_MISMATCH',
          detail: `会话 ${String(sessionId)} 的证书链尾前缀与全局链第 ${String(bound.receiptCount)} 条不一致`,
        });
      }
    }
  }

  /** 包级全局回执链复核（含验签）。 */
  private verifyGlobalReceipts(
    bundle: AuditBundle,
    trustStore: TrustStore | undefined,
    anchorTrust: Rfc3161TrustInput | undefined,
    problems: AuditBundleProblem[],
  ): void {
    if (bundle.receipts === undefined || bundle.receipts.length === 0) return;
    const issuerId = bundle.receipts[0]!.payload.issuerId;
    const receiptVerdict = this.packs.verify(
      { issuerId, exportedAt: bundle.exportedAt, receipts: bundle.receipts },
      trustStore,
      undefined,
      anchorTrust,
    );
    if (!receiptVerdict.ok) {
      problems.push({
        code: 'RECEIPTS_INVALID',
        detail: `全局回执链复核失败：${String(receiptVerdict.problems
          .map((problem) => problem.code)
          .join(','))}`,
      });
    }
  }

  /**
   * 执行图复核：节点会话必须在包内 + 图结构/签名。
   *
   * R4/p04-3：畸形图先由 `ExecutionGraphs.verify` 回 `MALFORMED_GRAPH`（不再 `.map` 裸解引用）；
   * R4/p02-4：返回图的签名声明/实查计数，供整包 `signatureChecked` 同口径汇总。
   * @returns 图签名的声明数与实查数。
   */
  private static verifyGraph(
    bundle: AuditBundle,
    seen: ReadonlySet<string>,
    trustStore: TrustStore | undefined,
    problems: AuditBundleProblem[],
  ): { readonly claims: number; readonly checked: number } {
    if (bundle.graph === undefined) return { claims: 0, checked: 0 };
    const graphVerdict = ExecutionGraphs.verify(
      bundle.graph,
      bundle.sessions.map((session) => ({ events: session.events })),
      trustStore !== undefined ? { trustStore } : {},
    );
    if (!graphVerdict.ok) {
      problems.push({
        code: 'GRAPH_INVALID',
        detail: `执行图复核失败：${String(graphVerdict.problems.map((problem) => problem.code).join(','))}`,
      });
    }
    if (graphVerdict.problems.some((problem) => problem.code === 'MALFORMED_GRAPH')) {
      // 形状非法时节点集合不可读：跳过会话归属比对（不把畸形输入再解引用一次）。
      return { claims: 0, checked: 0 };
    }
    const missing = [...AuditBundles.graphNodeIdsOf(bundle.graph)].filter(
      (sessionId) => !seen.has(sessionId),
    );
    if (missing.length > 0) {
      problems.push({
        code: 'GRAPH_INVALID',
        detail: `执行图引用了审计包中不存在的会话：${String(missing.join(', '))}`,
      });
    }
    return {
      claims: AuditBundles.hasGraphEnvelope(bundle.graph) ? 1 : 0,
      checked: graphVerdict.signatureChecked ? 1 : 0,
    };
  }

  /** 图节点会话 id（信封形态先解包；调用前已确认形状合法）。 */
  private static graphNodeIdsOf(value: unknown): readonly string[] {
    const graph = AuditBundles.hasGraphEnvelope(value)
      ? (value as SignedExecutionGraph).graph
      : (value as ExecutionGraph);
    return graph.nodes.map((node) => node.sessionId);
  }

  /** 图是否是已签名信封（`{graph, signature}`）；外部嵌入方可传信封形态。 */
  private static hasGraphEnvelope(value: unknown): boolean {
    return Shape.isObject(value) && Object.hasOwn(value, 'graph');
  }
}

const defaultBundles = new AuditBundles();
