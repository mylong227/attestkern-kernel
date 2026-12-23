import type { ActionReceipt } from "../../../contracts/ports/receipts/actionReceipt.ts";
import type { DisclosedEvent, DisclosurePack, DisclosurePackProblem, DisclosurePackSession, DisclosurePackVerdict } from '../../../contracts/ports/receipts/disclosurePack.ts';
import type { SignedDisclosurePack } from '../../../contracts/ports/receipts/disclosurePack/signedDisclosurePack.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import type { TrustStore } from '../auditPack/trustStore.ts';
import { AuditPacks } from '../auditPack/auditPacks.ts';
import type { BuildDisclosurePackOptions } from "../disclosurePack/buildDisclosurePackOptions.ts";
import type { VerifyDisclosurePackOptions } from "../disclosurePack/verifyDisclosurePackOptions.ts";
import { EnvelopeSignature } from "../envelopeSignature.ts";
import { EventMerkle } from "../eventMerkle.ts";
import { ExecutionCertificates } from '../executionCertificate/executionCertificates.ts';
import { ReceiptChain, type ReceiptSigner } from "../receiptChain.ts";
import { SelectiveReceiptProofs } from "../selectiveReceiptProofs.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/** 选择性披露包领域类（纯静态：最小披露构建与离线复核的唯一实现）。 */
export class DisclosurePacks {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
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
        receiptDisclosures: Shape.optional(Shape.arrayOf(Shape.objectOf({
          receipt: Shape.isObject, proof: Shape.isObject,
        }))),
      }),
    ),
  });

  /** 形状守卫（fail-closed：语义检查只做结构，不裸解引用外部 JSON）。 */
  private static isPackShape(value: unknown): value is DisclosurePack {
    return DisclosurePacks.packShape(value);
  }

  /** 签名信封形状（`version` 可选；缺 `alg`/`kid`/`value` 一律视为不可核）。 */
  private static readonly signatureShape = Shape.objectOf({
    alg: Shape.literal('EdDSA', 'ES256'),
    kid: Shape.isString,
    value: Shape.isString,
    version: Shape.optional(Shape.literal(1, 2)),
  });

  /**
   * 构建选择性披露包。
   * @param options runs/全局回执链/时间。
   * @returns 未签名披露包（`receipts` 只含必需前缀；无绑定时整项省略）。
   * @throws RangeError 披露下标越界；Error 下标重复 / 事件流跨会话 / 证书绑定超出链长。
   */
  public static build(options: BuildDisclosurePackOptions): DisclosurePack {
    const selectedSessions = new Set(options.runs.map((run) => run.certificate?.sessionId ?? run.events[0]?.sessionId));
    const requestedCount = Math.max(0, ...options.runs.map((run) =>
      run.certificate === undefined ? options.receipts?.length ?? 0 : run.certificate.receipt?.receiptCount ?? 0));
    const privateReceipts = options.receipts?.slice(0, requestedCount)
      .some((receipt) => !selectedSessions.has(receipt.payload.sessionId)) === true;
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
      let certificate =
        run.certificate ??
        ExecutionCertificates.build({
          events: run.events,
          ...(receipt !== undefined ? { receipt } : {}),
          ...(options.exportedAt !== undefined ? { issuedAt: options.exportedAt } : {}),
        });
      let receiptDisclosures;
      if (privateReceipts && certificate.receipt !== undefined) {
        const count = certificate.receipt.receiptCount;
        if (!Number.isSafeInteger(count) || count < 0 || count > (options.receipts?.length ?? 0)) {
          throw new AttestError(ErrorCode.LIMIT_EXCEEDED, '披露证书的回执条数超出所提供的回执链，形成悬空承诺');
        }
        const prefix = options.receipts!.slice(0, count);
        new ReceiptChain({ issuerId: certificate.receipt.issuerId, previous: prefix });
        const tailHash = prefix.length === 0 ? ReceiptChain.GENESIS : ReceiptChain.hashOf(prefix.at(-1)!.payload);
        if (tailHash !== certificate.receipt.tailHash) throw new AttestError(ErrorCode.VERIFICATION_FAILED, '披露证书与回执链尾不匹配');
        certificate = { ...certificate, receipt: {
          ...certificate.receipt, merkleRoot: SelectiveReceiptProofs.root(prefix),
        } };
        receiptDisclosures = SelectiveReceiptProofs.build(prefix, certificate.sessionId);
      }
      if (new Set(run.events.map((event) => event.sessionId)).size > 1) {
        throw new AttestError(ErrorCode.VERIFICATION_FAILED, `会话 ${String(certificate.sessionId)} 的事件流跨会话——披露包按单会话构建`);
      }
      const seen = new Set<number>();
      for (const index of run.indices) {
        if (!Number.isInteger(index) || index < 0 || index >= run.events.length) {
          throw new RangeError(
            `披露下标越界：${String(index)}（会话 ${String(certificate.sessionId)} 共 ${String(run.events.length)} 条事件）`,
          );
        }
        if (seen.has(index)) {
          throw new AttestError(ErrorCode.VERIFICATION_FAILED, `披露下标重复：${String(index)}（会话 ${String(certificate.sessionId)}）`);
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
        ...(receiptDisclosures !== undefined ? { receiptDisclosures } : {}),
      };
    });

    // 回执链裁剪到「最大绑定条数」——单链语义下这是可复核的最小披露。
    const maxBound = Math.max(0, ...sessions.map((s) => s.certificate.receipt?.receiptCount ?? 0));
    let receipts: readonly ActionReceipt[] | undefined;
    if (maxBound > 0 && !privateReceipts) {
      if (options.receipts === undefined || options.receipts.length < maxBound) {
        throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
          `证书绑定到全局链第 ${String(maxBound)} 条，但提供的回执链只有 ` +
            `${String(options.receipts?.length ?? 0)} 条——绑定成了不可核对的悬空承诺`,
        );
      }
      receipts = options.receipts.slice(0, maxBound);
      const disclosedIds = new Set(sessions.map((session) => session.sessionId));
      // 结构不可达：`privateReceipts` 已对 `slice(0, requestedCount)` 做过同一判定，而
      // `requestedCount >= maxBound`（maxBound 是各证书 receiptCount 的最大值），
      // 所以「privateReceipts=false」⇒ 更短的前缀里不可能出现未选择的会话。
      /* v8 ignore next 3 */
      if (receipts.some((entry) => !disclosedIds.has(entry.payload.sessionId))) {
        throw new AttestError(ErrorCode.VERIFICATION_FAILED, '披露包回执包含未选择的会话');
      }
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
      return { ok: false, problems: [{ code: 'MALFORMED_PACK', detail: `披露包形状非法` }], signatureChecked: false };
    }
    const problems: DisclosurePackProblem[] = [];
    // 2026-12-12 CR2 H4：空包不得判 ok（与 AuditPacks/AuditBundles 的 EMPTY_PACK/EMPTY_BUNDLE 同口径）。
    if (pack.sessions.length === 0 && (pack.receipts === undefined || pack.receipts.length === 0)) {
      problems.push({
        code: 'EMPTY_PACK',
        detail: '披露包没有任何可复核对象（sessions/receipts 均为空）：空真值不得判 ok',
      });
    }
    const seen = new Set<string>();
    for (const session of pack.sessions) {
      if (seen.has(session.sessionId)) {
        problems.push({ code: 'DUPLICATE_SESSION', detail: `重复会话：${String(session.sessionId)}` });
        continue;
      }
      seen.add(session.sessionId);
      DisclosurePacks.verifySession(session, problems);
    }
    DisclosurePacks.verifyReceiptPrefix(pack, options.trustStore, problems);
    let signatureChecked = false;
    if ('signature' in signed) {
      // 外部 JSON 的签名块不可信：`signature: null` 直接传给 EnvelopeSignature.verify
      // 会在读 `signature.alg` 时抛裸 TypeError，CLI 复核器整条栈崩溃而不是给问题码。
      if (!DisclosurePacks.signatureShape(signed.signature)) {
        problems.push({ code: 'MALFORMED_PACK', detail: '披露包签名块形状非法（缺 alg/kid/value）' });
      } else {
        const verdict = EnvelopeSignature.verify(pack, signed.signature, options.trustStore);
        if (!verdict.ok) {
          problems.push({ code: verdict.code, detail: `披露包${String(verdict.detail)}` });
        } else {
          // 只在「签名存在且验签通过」时才如实标记 checked（2026-11-13 二轮审查：
          // 无签名包是 m18 文档化的结构复核模式，ok 语义不变，但必须诚实标注
          // 「本包未做包级签名验证」，不得静默零标记）。
          signatureChecked = true;
        }
      }
    }
    return { ok: problems.length === 0, problems, signatureChecked };
  }

  /** 单会话复核：证书自洽 + 每条披露事件的包含证明。 */
  private static verifySession(session: DisclosurePackSession, problems: DisclosurePackProblem[]): void {
    const certificate = session.certificate;
    // 字段形状统一走 M14 证书守卫；跨会话（证书属于别的会话）单独判——两者根因不同。
    if (!ExecutionCertificates.isShape(certificate)) {
      problems.push({
        code: 'CERTIFICATE_INVALID',
        detail: `会话 ${String(session.sessionId)} 的证书缺失或字段非法`,
      });
      return;
    }
    if (certificate.sessionId !== session.sessionId) {
      problems.push({
        code: 'SESSION_MISMATCH',
        detail: `会话 ${String(session.sessionId)} 挂的是 ${String(certificate.sessionId)} 的证书`,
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
          detail: `会话 ${String(session.sessionId)} 披露下标非法或重复：${String(index)}（证书承诺 ${String(certificate.eventCount)} 条）`,
        });
        continue;
      }
      disclosedIndex.add(index);
      if (item.event?.sessionId !== session.sessionId) {
        problems.push({
          code: 'SESSION_MISMATCH',
          detail: `会话 ${String(session.sessionId)} 披露了其它会话的事件（下标 ${String(index)}）`,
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
          detail: `会话 ${String(session.sessionId)} 下标 ${String(index)} 的包含证明不能锚定到证书根`,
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
    const sessions = pack.sessions.filter((session) => ExecutionCertificates.isShape(session.certificate));
    for (const session of sessions) {
      if (session.receiptDisclosures !== undefined && !SelectiveReceiptProofs.verify(
        session.certificate.receipt, session.sessionId, session.receiptDisclosures,
      )) {
        problems.push({ code: 'RECEIPT_BINDING_MISMATCH', detail: '会话回执包含证明无效' });
      }
    }
    const bindings = sessions
      .filter((session) => session.receiptDisclosures === undefined)
      .map((session) => session.certificate.receipt)
      .filter((receipt) => receipt !== undefined);
    if (bindings.length === 0) return;
    if (pack.receipts === undefined) {
      problems.push({
        code: 'RECEIPT_BINDING_MISMATCH',
        detail: `${String(bindings.length)} 个证书绑定回执链，但包内无回执链前缀——绑定不可核对`,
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
          detail: `回执链前缀复核失败：${String(verdict.problems.map((problem) => problem.code).join(','))}`,
        });
      }
    }
    for (const session of sessions) {
      if (session.receiptDisclosures !== undefined) continue;
      const bound = session.certificate.receipt;
      if (bound === undefined) continue;
      if (bound.receiptCount < 0 || bound.receiptCount > chain.length) {
        problems.push({
          code: 'RECEIPT_BINDING_MISMATCH',
          detail: `会话 ${String(session.sessionId)} 的证书绑定条数 ${String(bound.receiptCount)} 超出前缀长度 ${String(chain.length)}`,
        });
        continue;
      }
      if (bound.receiptCount === 0) {
        if (chain.length !== 0) {
          problems.push({
            code: 'RECEIPT_BINDING_MISMATCH',
            detail: `会话 ${String(session.sessionId)} 的证书绑定空链，但前缀有 ${String(chain.length)} 条`,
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
          detail: `会话 ${String(session.sessionId)} 的证书链尾前缀与前缀第 ${String(bound.receiptCount)} 条不一致`,
        });
      }
    }
  }
}
