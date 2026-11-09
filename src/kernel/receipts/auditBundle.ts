/**
 * 审计包（M16）：离线复核的**单文件交付物**。
 *
 * 构造：逐会话生成（或复用）执行证书，回执链存在时把链尾绑进证书；可选把执行图一起打包；
 * 可选给整包签名。复核：`AuditBundles.verify` 一次跑完事件证书/回执链/执行图/整包签名。
 *
 * @maturity L1 — 逐层复核与篡改检出由契约判据钉死；未实现压缩/加密/分片传输
 * @maturityEvidence tests/contract/auditBundle.test.ts
 */
import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import type { ActionReceipt } from '../../contracts/ports/receipts/actionReceipt.ts';
import type {
  AuditBundle,
  AuditBundleProblem,
  AuditBundleProblemCode,
  AuditBundleSession,
  AuditBundleVerdict,
  SignedAuditBundle,
} from '../../contracts/ports/receipts/auditBundle.ts';
import type { ExecutionCertificate } from '../../contracts/ports/receipts/executionCertificate.ts';
import type { SignedExecutionCertificate } from '../../contracts/ports/receipts/executionCertificate.ts';
import type { ExecutionGraph } from '../../contracts/ports/receipts/executionGraph.ts';
import type { AuditPack } from '../../contracts/ports/receipts/auditPack.ts';
import type { AatReliabilitySummary } from '../../contracts/ports/receipts/aat.ts';
import type { TrustStore } from './auditPack.ts';
import { AuditPacks } from './auditPack.ts';
import { ExecutionCertificates } from './executionCertificate.ts';
import { ExecutionGraphs } from './executionGraph.ts';
import { ReceiptChain, type ReceiptSigner } from './receiptChain.ts';
import { EnvelopeSignature } from './envelopeSignature.ts';
import { Shape } from '../util/shapeGuard.ts';
import type { Rfc3161TrustInput } from './anchors/rfc3161Verifier.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 单个会话输入（构建包用）。 */
export interface AuditBundleRun {
  readonly events: readonly SessionEvent[];
  readonly receipts?: readonly ActionReceipt[] | undefined;
  /** 复用已构造证书（缺省按 events/receipts 重建）。 */
  readonly certificate?: ExecutionCertificate | undefined;
}

/** 构建选项。 */
export interface BuildAuditBundleOptions {
  readonly runs: readonly AuditBundleRun[];
  readonly graph?: ExecutionGraph | undefined;
  /** issuer 全局回执链（跨会话共享；证书绑定按前缀在链中核对）。 */
  readonly receipts?: readonly ActionReceipt[] | undefined;
  readonly exportedAt?: string | undefined;
  /** 可选：可靠性报告摘要（写入包级 `reliability`）。 */
  readonly reliability?: AatReliabilitySummary | undefined;
}

/** 复核选项。 */
export interface VerifyAuditBundleOptions {
  /** 信任根（kid → 公钥）；给出时整包/证书/回执的签名材料会被真正验签。 */
  readonly trustStore?: TrustStore | undefined;
  /** 可选**带外**承诺（2026-11-08 审计 P1）：来自复核方信任的通道，而非包内自洽值。 */
  readonly expected?: AuditBundleExpectation | undefined;
  /**
   * RFC3161 锚定的信任输入（可选，2026-11-08 巡检 §5.3）：给出时包内回执的锚定令牌会被
   * 真正验签（messageImprint + CMS 签名）；不给时锚定结论为 `ANCHOR_UNTRUSTED`（不谎称已验证）。
   */
  readonly anchorTrust?: Rfc3161TrustInput | undefined;
}

/**
 * 带外承诺（可选）：复核方从**包外可信通道**拿到的承诺值。
 *
 * 为什么需要（2026-11-08 审计 P1）：`AuditBundle` 内的证书与回执链都是包内自洽计算的结果，
 * 攻击者截断事件/回执后**重算证书字段**即可得到一份新的自洽包，结构复核无从发现。
 * 只有把「应有几条回执 / 尾哈希 / 各会话事件条数」从包外钉住，才能检出截断与整体重写。
 *
 * 未提供时仍做结构复核（不强制），但结论会带 `COMMITMENT_UNVERIFIED` 且
 * `signatureChecked:false`——ok:true 只表示「结构自洽」，不表示「未被篡改」。
 */
export interface AuditBundleExpectation {
  /** 期望的全局回执链条数（含创世；包内无全局链时为 0）。 */
  readonly receiptCount?: number | undefined;
  /** 期望的全局回执链尾条 payloadHash（空链为 64 个 '0'）。 */
  readonly tailHash?: string | undefined;
  /** 期望的各会话事件条数（会话集合必须与包内一致，逐会话比对）。 */
  readonly sessionEventCounts?: Readonly<Record<string, number>> | undefined;
}

/** 审计包领域类（纯静态：构建/签名/摘要/四层一次复核的唯一实现）。 */
export class AuditBundles {
  private constructor() {}

  /** 审计包形状（schema 即类型表；结构与判定的对齐由 M16 契约判据钉死）。 */
  private static readonly bundleShape = Shape.objectOf({
    version: Shape.literal(1),
    exportedAt: Shape.isString,
    sessions: Shape.arrayOf(
      Shape.objectOf({
        sessionId: Shape.isString,
        events: Shape.arrayOf(Shape.isObject),
        certificate: Shape.isObject,
      }),
    ),
  });

  /** 形状守卫。 */
  private static isBundleShape(value: unknown): value is AuditBundle {
    return AuditBundles.bundleShape(value);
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
    const sessions: AuditBundleSession[] = options.runs.map((run) => {
      const receipt = AuditBundles.receiptBindingOf(run.receipts);
      const certificate =
        run.certificate ??
        ExecutionCertificates.build({
          events: run.events,
          ...(receipt !== undefined ? { receipt } : {}),
          ...(options.exportedAt !== undefined ? { issuedAt: options.exportedAt } : {}),
        });
      if (receipt !== undefined && certificate.receipt === undefined) {
        throw new Error(
          KernelTexts.get('auditBundle.sessions.error.1', { arg0: String(certificate.sessionId) }) +
            KernelTexts.get('auditBundle.sessions.error.2'),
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
      exportedAt: options.exportedAt ?? new Date().toISOString(),
      sessions,
      ...(options.graph !== undefined ? { graph: options.graph } : {}),
      ...(options.receipts !== undefined ? { receipts: options.receipts } : {}),
      ...(options.reliability !== undefined ? { reliability: options.reliability } : {}),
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
    const bundle = 'bundle' in signed ? signed.bundle : signed;
    const problems: AuditBundleProblem[] = [];
    if (!AuditBundles.isBundleShape(bundle)) {
      return {
        ok: false,
        problems: [{ code: 'MALFORMED_BUNDLE', detail: KernelTexts.get('auditBundle.verify.detail.1') }],
        signatureChecked: false,
        commitmentChecked: false,
      };
    }
    // 2026-11-08 审计 P1（空包真空合格）：sessions 为空时旧实现 problems 为空 ⇒ ok:true。
    // 没有任何会话/事件/证书可复核的对象不得判 ok，机读为 EMPTY_BUNDLE。
    if (bundle.sessions.length === 0) {
      problems.push({
        code: 'EMPTY_BUNDLE',
        detail: KernelTexts.get('auditBundle.verify.detail.2'),
      });
    }
    const seen = new Set<string>();
    let certificateClaims = 0;
    let certificateChecked = 0;
    for (const session of bundle.sessions) {
      if (seen.has(session.sessionId)) {
        problems.push({ code: 'DUPLICATE_SESSION', detail: KernelTexts.get('auditBundle.verify.detail.3', { arg0: String(session.sessionId) }) });
        continue;
      }
      seen.add(session.sessionId);
      const outcome = AuditBundles.verifySession(session, bundle, options, problems);
      certificateClaims += outcome.claims;
      certificateChecked += outcome.checked;
    }
    AuditBundles.verifyGlobalReceipts(bundle, options.trustStore, options.anchorTrust, problems);
    AuditBundles.verifyGraph(bundle, seen, options.trustStore, problems);
    let envelopeClaims = 0;
    let envelopeChecked = 0;
    if ('signature' in signed) {
      envelopeClaims = 1;
      if (options.trustStore?.[signed.signature.kid] !== undefined) {
        envelopeChecked = 1;
      }
      const verdict = EnvelopeSignature.verify(bundle, signed.signature, options.trustStore);
      if (!verdict.ok) {
        problems.push({ code: verdict.code, detail: KernelTexts.get('auditBundle.verify.detail.4', { arg0: String(verdict.detail) }) });
      }
    }
    const claims = certificateClaims + envelopeClaims;
    const checked = certificateChecked + envelopeChecked;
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
            KernelTexts.get('auditBundle.verifyCommitment.detail.1') +
            KernelTexts.get('auditBundle.verifyCommitment.detail.2'),
        });
      }
      return false;
    }
    const receipts = bundle.receipts ?? [];
    if (expected.receiptCount !== undefined && receipts.length !== expected.receiptCount) {
      problems.push({
        code: 'COMMITMENT_MISMATCH',
        detail: KernelTexts.get('auditBundle.verifyCommitment.detail.3', { arg0: String(expected.receiptCount), arg1: String(receipts.length) }),
      });
    }
    const actualTail =
      receipts.length === 0
        ? ReceiptChain.GENESIS
        : ReceiptChain.hashOf(receipts.at(-1)!.payload);
    if (expected.tailHash !== undefined && actualTail !== expected.tailHash) {
      problems.push({
        code: 'COMMITMENT_MISMATCH',
        detail: KernelTexts.get('auditBundle.verifyCommitment.detail.4', { arg0: String(expected.tailHash.slice(0, 12)), arg1: String(actualTail.slice(0, 12)) }),
      });
    }
    if (expected.sessionEventCounts !== undefined) {
      const committed = Object.entries(expected.sessionEventCounts);
      if (committed.length !== bundle.sessions.length) {
        problems.push({
          code: 'COMMITMENT_MISMATCH',
          detail: KernelTexts.get('auditBundle.verifyCommitment.detail.5', { arg0: String(committed.length), arg1: String(bundle.sessions.length) }),
        });
      }
      for (const [sessionId, count] of committed) {
        const session = bundle.sessions.find((entry) => entry.sessionId === sessionId);
        if (session === undefined) {
          problems.push({
            code: 'COMMITMENT_MISMATCH',
            detail: KernelTexts.get('auditBundle.verifyCommitment.detail.6', { arg0: String(sessionId) }),
          });
          continue;
        }
        if (session.events.length !== count) {
          problems.push({
            code: 'COMMITMENT_MISMATCH',
            detail: KernelTexts.get('auditBundle.verifyCommitment.detail.7', { arg0: String(sessionId), arg1: String(count), arg2: String(session.events.length) }),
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
  private static verifySession(
    session: AuditBundleSession,
    bundle: AuditBundle,
    options: VerifyAuditBundleOptions,
    problems: AuditBundleProblem[],
  ): { claims: number; checked: number } {
    if (session.events.some((event) => event.sessionId !== session.sessionId)) {
      problems.push({
        code: 'SESSION_MISMATCH',
        detail: KernelTexts.get('auditBundle.verifySession.detail.1', { arg0: String(session.sessionId) }),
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
          detail: KernelTexts.get('auditBundle.verifySession.detail.2', { arg0: String(session.sessionId) }),
        });
      }
      if (structural.length > 0) {
        problems.push({
          code: 'CERTIFICATE_INVALID',
          detail: KernelTexts.get('auditBundle.verifySession.detail.3', { arg0: String(session.sessionId), arg1: String(structural
            .map((problem) => problem.code)
            .join(',')) }),
        });
      }
    }
    if (session.receipts !== undefined) {
      AuditBundles.verifySessionReceipts(
        session.sessionId,
        certificate,
        session.receipts,
        bundle.exportedAt,
        options.trustStore,
        options.anchorTrust,
        problems,
      );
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
  private static verifySessionReceipts(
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
        detail: KernelTexts.get('auditBundle.verifySessionReceipts.detail.1', { arg0: String(sessionId) }),
      });
    } else if (
      binding.issuerId !== certificate.receipt.issuerId ||
      binding.receiptCount !== certificate.receipt.receiptCount ||
      binding.tailHash !== certificate.receipt.tailHash
    ) {
      problems.push({
        code: 'RECEIPT_BINDING_MISMATCH',
        detail: KernelTexts.get('auditBundle.verifySessionReceipts.detail.2', { arg0: String(sessionId) }),
      });
    }
    const pack: AuditPack = {
      issuerId: binding?.issuerId ?? certificate.receipt?.issuerId ?? 'unknown',
      exportedAt,
      receipts,
    };
    const receiptVerdict = AuditPacks.verify(
      pack,
      trustStore,
      binding !== undefined ? binding : undefined,
      anchorTrust,
    );
    if (!receiptVerdict.ok) {
      problems.push({
        code: 'RECEIPTS_INVALID',
        detail: KernelTexts.get('auditBundle.verifySessionReceipts.detail.3', { arg0: String(sessionId), arg1: String(receiptVerdict.problems
          .map((problem) => problem.code)
          .join(',')) }),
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
        detail: KernelTexts.get('auditBundle.verifyGlobalBinding.detail.1', { arg0: String(sessionId), arg1: String(bound.receiptCount), arg2: String(chain.length) }),
      });
    } else if (bound.receiptCount === 0) {
      if (chain.length !== 0) {
        problems.push({
          code: 'RECEIPT_BINDING_MISMATCH',
          detail: KernelTexts.get('auditBundle.verifyGlobalBinding.detail.2', { arg0: String(sessionId), arg1: String(chain.length) }),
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
          detail: KernelTexts.get('auditBundle.verifyGlobalBinding.detail.3', { arg0: String(sessionId), arg1: String(bound.receiptCount) }),
        });
      }
    }
  }

  /** 包级全局回执链复核（含验签）。 */
  private static verifyGlobalReceipts(
    bundle: AuditBundle,
    trustStore: TrustStore | undefined,
    anchorTrust: Rfc3161TrustInput | undefined,
    problems: AuditBundleProblem[],
  ): void {
    if (bundle.receipts === undefined || bundle.receipts.length === 0) return;
    const issuerId = bundle.receipts[0]!.payload.issuerId;
    const receiptVerdict = AuditPacks.verify(
      { issuerId, exportedAt: bundle.exportedAt, receipts: bundle.receipts },
      trustStore,
      undefined,
      anchorTrust,
    );
    if (!receiptVerdict.ok) {
      problems.push({
        code: 'RECEIPTS_INVALID',
        detail: KernelTexts.get('auditBundle.verifyGlobalReceipts.detail.1', { arg0: String(receiptVerdict.problems
          .map((problem) => problem.code)
          .join(',')) }),
      });
    }
  }

  /** 执行图复核：节点会话必须在包内 + 图结构/签名。 */
  private static verifyGraph(
    bundle: AuditBundle,
    seen: ReadonlySet<string>,
    trustStore: TrustStore | undefined,
    problems: AuditBundleProblem[],
  ): void {
    if (bundle.graph === undefined) return;
    const graphSessions = new Set(bundle.graph.nodes.map((node) => node.sessionId));
    const missing = [...graphSessions].filter((sessionId) => !seen.has(sessionId));
    if (missing.length > 0) {
      problems.push({
        code: 'GRAPH_INVALID',
        detail: KernelTexts.get('auditBundle.verifyGraph.detail.1', { arg0: String(missing.join(', ')) }),
      });
    }
    const graphVerdict = ExecutionGraphs.verify(
      bundle.graph,
      bundle.sessions.map((session) => ({ events: session.events })),
      trustStore !== undefined ? { trustStore } : {},
    );
    if (!graphVerdict.ok) {
      problems.push({
        code: 'GRAPH_INVALID',
        detail: KernelTexts.get('auditBundle.verifyGraph.detail.2', { arg0: String(graphVerdict.problems.map((problem) => problem.code).join(',')) }),
      });
    }
  }
}

/** 已签名审计包（契约类型再导出，保持既有引入路径）。 */
export type { SignedAuditBundle } from '../../contracts/ports/receipts/auditBundle.ts';
