/**
 * 选择性披露包（M18）：构建与离线复核「最小披露仍可验」的交付物。
 *
 * 与审计包（M16）的分工：审计包交付**全量**事件流（归档取证）；披露包只交付
 * 选中的子集事件，每条附 M14 的包含证明锚回证书 Merkle 根——收证方不拿全量流
 * 也能逐条复核「这条事件属于这次运行、在这个位置」。回执链按证书绑定裁剪到
 * **必需前缀**（第 1 条到最大绑定条数），是包级全局链的自然最小化。
 *
 * 复核层序：形状 → 证书自洽 → 逐条包含证明 → 回执链前缀 → 绑定比对 → 整包签名。
 * 未实现：子集之外的存在性证明（不证明未披露事件存在/不存在）、跨包披露引用。
 *
 * @maturity L1 — roundtrip / 最小化 / 篡改矩阵 / 前缀绑定 / 签名语义由契约判据钉死
 * @maturityEvidence tests/contract/disclosurePack.test.ts
 */
import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import type { ActionReceipt } from '../../contracts/ports/receipts/actionReceipt.ts';
import type {
  DisclosurePack,
  DisclosurePackProblem,
  DisclosurePackSession,
  DisclosurePackVerdict,
  DisclosedEvent,
  SignedDisclosurePack,
} from '../../contracts/ports/receipts/disclosurePack.ts';
import type { ExecutionCertificate } from '../../contracts/ports/receipts/executionCertificate.ts';
import type { TrustStore } from './auditPack.ts';
import { AuditPacks } from './auditPack.ts';
import { ExecutionCertificates } from './executionCertificate.ts';
import { EnvelopeSignature } from './envelopeSignature.ts';
import { EventMerkle } from './eventMerkle.ts';
import { ReceiptChain, type ReceiptSigner } from './receiptChain.ts';
import { Shape } from '../util/shapeGuard.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 单个会话输入：全量事件流（证明源，**不**整体出包）+ 披露下标。 */
export interface DisclosurePackRun {
  /** 该会话的完整事件流（用于计算包含证明；包内只出现选中子集）。 */
  readonly events: readonly SessionEvent[];
  /** 要披露的事件下标（0 起；构建时升序去重）。 */
  readonly indices: readonly number[];
  /** 复用已构造证书（缺省按 events 重建；带全局回执链时绑定其当前尾）。 */
  readonly certificate?: ExecutionCertificate | undefined;
}

/** 构建选项。 */
export interface BuildDisclosurePackOptions {
  readonly runs: readonly DisclosurePackRun[];
  /** issuer 全局回执链（跨会话共享）；按证书绑定裁剪为必需前缀。 */
  readonly receipts?: readonly ActionReceipt[] | undefined;
  readonly exportedAt?: string | undefined;
}

/** 复核选项。 */
export interface VerifyDisclosurePackOptions {
  readonly trustStore?: TrustStore | undefined;
}

/** 选择性披露包领域类（纯静态：最小披露构建与离线复核的唯一实现）。 */
export class DisclosurePacks {
  private constructor() {}

  /** 披露包形状（schema 即类型表；结构与判定的对齐由 M18 契约判据钉死）。 */
  private static readonly packShape = Shape.objectOf({
    kind: Shape.literal('disclosure-pack'),
    version: Shape.literal(1),
    exportedAt: Shape.isString,
    sessions: Shape.arrayOf(
      Shape.objectOf({
        sessionId: Shape.isString,
        certificate: Shape.isObject,
        disclosed: Shape.arrayOf(Shape.objectOf({ event: Shape.isObject, proof: Shape.isObject })),
      }),
    ),
  });

  /** 形状守卫（fail-closed：语义检查只做结构，不裸解引用外部 JSON）。 */
  private static isPackShape(value: unknown): value is DisclosurePack {
    return DisclosurePacks.packShape(value);
  }

  /**
   * 构建选择性披露包。
   * @param options runs/全局回执链/时间。
   * @returns 未签名披露包（`receipts` 只含必需前缀；无绑定时整项省略）。
   * @throws RangeError 披露下标越界；Error 下标重复 / 事件流跨会话 / 证书绑定超出链长。
   */
  public static build(options: BuildDisclosurePackOptions): DisclosurePack {
    const sessions = options.runs.map((run) => {
      const receipt =
        options.receipts === undefined || options.receipts.length === 0
          ? undefined
          : (() => {
              const last = options.receipts.at(-1)!;
              return {
                issuerId: last.payload.issuerId,
                receiptCount: options.receipts.length,
                tailHash: ReceiptChain.hashOf(last.payload),
              };
            })();
      const certificate =
        run.certificate ??
        ExecutionCertificates.build({
          events: run.events,
          ...(receipt !== undefined ? { receipt } : {}),
          ...(options.exportedAt !== undefined ? { issuedAt: options.exportedAt } : {}),
        });
      if (new Set(run.events.map((event) => event.sessionId)).size > 1) {
        throw new Error(KernelTexts.get('disclosurePack.sessions.error.1', { arg0: String(certificate.sessionId) }));
      }
      const seen = new Set<number>();
      for (const index of run.indices) {
        if (!Number.isInteger(index) || index < 0 || index >= run.events.length) {
          throw new RangeError(
            KernelTexts.get('disclosurePack.sessions.error.2', { arg0: String(index), arg1: String(certificate.sessionId), arg2: String(run.events.length) }),
          );
        }
        if (seen.has(index)) {
          throw new Error(KernelTexts.get('disclosurePack.sessions.error.3', { arg0: String(index), arg1: String(certificate.sessionId) }));
        }
        seen.add(index);
      }
      const leaves = run.events.map((event) => EventMerkle.leafHash(event));
      const disclosed: DisclosedEvent[] = [...run.indices]
        .sort((a, b) => a - b)
        .map((index) => ({
          event: run.events[index]!,
          proof: EventMerkle.proveLeaf(leaves, index),
        }));
      return {
        sessionId: certificate.sessionId,
        certificate,
        disclosed,
      };
    });

    // 回执链裁剪到「最大绑定条数」——单链语义下这是可复核的最小披露。
    const maxBound = Math.max(0, ...sessions.map((s) => s.certificate.receipt?.receiptCount ?? 0));
    let receipts: readonly ActionReceipt[] | undefined;
    if (maxBound > 0) {
      if (options.receipts === undefined || options.receipts.length < maxBound) {
        throw new Error(
          KernelTexts.get('disclosurePack.build.error.1', { arg0: String(maxBound) }) +
            KernelTexts.get('disclosurePack.build.error.2', { arg0: String(options.receipts?.length ?? 0) }),
        );
      }
      receipts = options.receipts.slice(0, maxBound);
    }
    return {
      kind: 'disclosure-pack',
      version: 1,
      exportedAt: options.exportedAt ?? new Date().toISOString(),
      sessions,
      ...(receipts !== undefined ? { receipts } : {}),
    };
  }

  /**
   * 给披露包签名（对 `JCS(pack)` 裸字节）。
   * @param pack 披露包。
   * @param signer 签名器。
   * @returns 已签名披露包。
   */
  public static async sign(pack: DisclosurePack, signer: ReceiptSigner): Promise<SignedDisclosurePack> {
    return { pack, signature: await EnvelopeSignature.sign(pack, signer) };
  }

  /** 披露包内容摘要（hex；供公告/外部锚定）。 */
  public static digest(pack: DisclosurePack): string {
    return EnvelopeSignature.digest(pack);
  }

  /**
   * 离线复核披露包（零出网）：证书自洽 → 包含证明 → 回执前缀 → 绑定 → 整包签名。
   * @param signed 已签名包（或未签名包）。
   * @param options 信任根。
   * @returns 复核结论。
   */
  public static verify(
    signed: SignedDisclosurePack | DisclosurePack,
    options: VerifyDisclosurePackOptions = {},
  ): DisclosurePackVerdict {
    const pack = 'pack' in signed ? signed.pack : signed;
    if (!DisclosurePacks.isPackShape(pack)) {
      return { ok: false, problems: [{ code: 'MALFORMED_PACK', detail: KernelTexts.get('disclosurePack.verify.detail.1') }] };
    }
    const problems: DisclosurePackProblem[] = [];
    const seen = new Set<string>();
    for (const session of pack.sessions) {
      if (seen.has(session.sessionId)) {
        problems.push({ code: 'DUPLICATE_SESSION', detail: KernelTexts.get('disclosurePack.verify.detail.2', { arg0: String(session.sessionId) }) });
        continue;
      }
      seen.add(session.sessionId);
      DisclosurePacks.verifySession(session, problems);
    }
    DisclosurePacks.verifyReceiptPrefix(pack, options.trustStore, problems);
    if ('signature' in signed) {
      const verdict = EnvelopeSignature.verify(pack, signed.signature, options.trustStore);
      if (!verdict.ok) {
        problems.push({ code: verdict.code, detail: KernelTexts.get('disclosurePack.verify.detail.3', { arg0: String(verdict.detail) }) });
      }
    } else {
      // 2026-11-12 审计 P2（M52）：既无信封签名也无信任根 ⇒ 整包没有任何密码学检查，
      // 与 AuditBundles 的诚实口径对齐——「没查必须说没查」，不得静默 ok:true。
      problems.push({
        code: 'COMMITMENT_UNVERIFIED',
        detail: KernelTexts.get('disclosurePack.verify.detail.4'),
      });
    }
    return { ok: problems.length === 0, problems };
  }

  /** 单会话复核：证书自洽 + 每条披露事件的包含证明。 */
  private static verifySession(session: DisclosurePackSession, problems: DisclosurePackProblem[]): void {
    const certificate = session.certificate;
    // 字段形状统一走 M14 证书守卫；跨会话（证书属于别的会话）单独判——两者根因不同。
    if (!ExecutionCertificates.isShape(certificate)) {
      problems.push({
        code: 'CERTIFICATE_INVALID',
        detail: KernelTexts.get('disclosurePack.verifySession.detail.1', { arg0: String(session.sessionId) }),
      });
      return;
    }
    if (certificate.sessionId !== session.sessionId) {
      problems.push({
        code: 'SESSION_MISMATCH',
        detail: KernelTexts.get('disclosurePack.verifySession.detail.2', { arg0: String(session.sessionId), arg1: String(certificate.sessionId) }),
      });
      return;
    }
    const disclosedIndex = new Set<number>();
    for (const item of session.disclosed) {
      const index = item.proof?.index;
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= certificate.eventCount ||
        disclosedIndex.has(index)
      ) {
        problems.push({
          code: 'PROOF_INVALID',
          detail: KernelTexts.get('disclosurePack.verifySession.detail.3', { arg0: String(session.sessionId), arg1: String(index), arg2: String(certificate.eventCount) }),
        });
        continue;
      }
      disclosedIndex.add(index);
      if (item.event?.sessionId !== session.sessionId) {
        problems.push({
          code: 'SESSION_MISMATCH',
          detail: KernelTexts.get('disclosurePack.verifySession.detail.4', { arg0: String(session.sessionId), arg1: String(index) }),
        });
        continue;
      }
      const leaf = EventMerkle.leafHash(item.event);
      if (
        !EventMerkle.verifyInclusion(leaf, item.proof) ||
        item.proof.root !== certificate.eventRoot ||
        item.proof.eventCount !== certificate.eventCount
      ) {
        problems.push({
          code: 'PROOF_INVALID',
          detail: KernelTexts.get('disclosurePack.verifySession.detail.5', { arg0: String(session.sessionId), arg1: String(index) }),
        });
      }
    }
  }

  /** 回执前缀复核：链自身 + 每个证书绑定在前缀上的位置比对。 */
  private static verifyReceiptPrefix(
    pack: DisclosurePack,
    trustStore: TrustStore | undefined,
    problems: DisclosurePackProblem[],
  ): void {
    const bindings = pack.sessions
      .map((session) => session.certificate.receipt)
      .filter((receipt) => receipt !== undefined);
    if (bindings.length === 0) return;
    if (pack.receipts === undefined) {
      problems.push({
        code: 'RECEIPT_BINDING_MISMATCH',
        detail: KernelTexts.get('disclosurePack.verifyReceiptPrefix.detail.1', { arg0: String(bindings.length) }),
      });
      return;
    }
    const chain = pack.receipts;
    if (chain.length > 0) {
      const issuerId = chain[0]!.payload.issuerId;
      const verdict = AuditPacks.verify(
        { issuerId, exportedAt: pack.exportedAt, receipts: chain },
        trustStore,
      );
      if (!verdict.ok) {
        problems.push({
          code: 'RECEIPTS_INVALID',
          detail: KernelTexts.get('disclosurePack.verifyReceiptPrefix.detail.2', { arg0: String(verdict.problems.map((problem) => problem.code).join(',')) }),
        });
      }
    }
    for (const session of pack.sessions) {
      const bound = session.certificate.receipt;
      if (bound === undefined) continue;
      if (bound.receiptCount < 0 || bound.receiptCount > chain.length) {
        problems.push({
          code: 'RECEIPT_BINDING_MISMATCH',
          detail: KernelTexts.get('disclosurePack.verifyReceiptPrefix.detail.3', { arg0: String(session.sessionId), arg1: String(bound.receiptCount), arg2: String(chain.length) }),
        });
        continue;
      }
      if (bound.receiptCount === 0) {
        if (chain.length !== 0) {
          problems.push({
            code: 'RECEIPT_BINDING_MISMATCH',
            detail: KernelTexts.get('disclosurePack.verifyReceiptPrefix.detail.4', { arg0: String(session.sessionId), arg1: String(chain.length) }),
          });
        }
        continue;
      }
      const atCount = chain[bound.receiptCount - 1]!;
      if (
        atCount.payload.issuerId !== bound.issuerId ||
        ReceiptChain.hashOf(atCount.payload) !== bound.tailHash
      ) {
        problems.push({
          code: 'RECEIPT_BINDING_MISMATCH',
          detail: KernelTexts.get('disclosurePack.verifyReceiptPrefix.detail.5', { arg0: String(session.sessionId), arg1: String(bound.receiptCount) }),
        });
      }
    }
  }
}
