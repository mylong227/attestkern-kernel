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
import { verifyAuditPack } from './auditPack.ts';
import { buildExecutionCertificate } from './executionCertificate.ts';
import {
  jcsEnvelopeDigest,
  signJcsEnvelope,
  verifyJcsEnvelopeSignature,
} from './envelopeSignature.ts';
import { eventLeafHash, proveLeafInclusion, verifyInclusion } from './eventMerkle.ts';
import { payloadHashOf, type ReceiptSigner } from './receiptChain.ts';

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

/**
 * 构建选择性披露包。
 * @param options runs/全局回执链/时间。
 * @returns 未签名披露包（`receipts` 只含必需前缀；无绑定时整项省略）。
 * @throws RangeError 披露下标越界；Error 下标重复 / 事件流跨会话 / 证书绑定超出链长。
 */
export function buildDisclosurePack(options: BuildDisclosurePackOptions): DisclosurePack {
  const sessions = options.runs.map((run) => {
    const receipt =
      options.receipts === undefined || options.receipts.length === 0
        ? undefined
        : (() => {
            const last = options.receipts.at(-1)!;
            return {
              issuerId: last.payload.issuerId,
              receiptCount: options.receipts.length,
              tailHash: payloadHashOf(last.payload),
            };
          })();
    const certificate =
      run.certificate ??
      buildExecutionCertificate({
        events: run.events,
        ...(receipt !== undefined ? { receipt } : {}),
        ...(options.exportedAt !== undefined ? { issuedAt: options.exportedAt } : {}),
      });
    if (new Set(run.events.map((event) => event.sessionId)).size > 1) {
      throw new Error(`会话 ${certificate.sessionId} 的事件流跨会话——披露包按单会话构建`);
    }
    const seen = new Set<number>();
    for (const index of run.indices) {
      if (!Number.isInteger(index) || index < 0 || index >= run.events.length) {
        throw new RangeError(
          `披露下标越界：${String(index)}（会话 ${certificate.sessionId} 共 ${String(run.events.length)} 条事件）`,
        );
      }
      if (seen.has(index)) {
        throw new Error(`披露下标重复：${String(index)}（会话 ${certificate.sessionId}）`);
      }
      seen.add(index);
    }
    const leaves = run.events.map((event) => eventLeafHash(event));
    const disclosed: DisclosedEvent[] = [...run.indices]
      .sort((a, b) => a - b)
      .map((index) => ({
        event: run.events[index]!,
        proof: proveLeafInclusion(leaves, index),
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
        `证书绑定到全局链第 ${String(maxBound)} 条，但提供的回执链只有 ` +
          `${String(options.receipts?.length ?? 0)} 条——绑定成了不可核对的悬空承诺`,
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
export async function signDisclosurePack(
  pack: DisclosurePack,
  signer: ReceiptSigner,
): Promise<SignedDisclosurePack> {
  return { pack, signature: await signJcsEnvelope(pack, signer) };
}

/** 披露包内容摘要（hex；供公告/外部锚定）。 */
export function disclosurePackDigest(pack: DisclosurePack): string {
  return jcsEnvelopeDigest(pack);
}

/**
 * 离线复核披露包（零出网）：证书自洽 → 包含证明 → 回执前缀 → 绑定 → 整包签名。
 * @param signed 已签名包（或未签名包）。
 * @param options 信任根。
 * @returns 复核结论。
 */
export function verifyDisclosurePack(
  signed: SignedDisclosurePack | DisclosurePack,
  options: VerifyDisclosurePackOptions = {},
): DisclosurePackVerdict {
  const pack = 'pack' in signed ? signed.pack : signed;
  if (!isPackShape(pack)) {
    return { ok: false, problems: [{ code: 'MALFORMED_PACK', detail: '披露包形状非法' }] };
  }
  const problems: DisclosurePackProblem[] = [];
  const seen = new Set<string>();
  for (const session of pack.sessions) {
    if (seen.has(session.sessionId)) {
      problems.push({ code: 'DUPLICATE_SESSION', detail: `重复会话：${session.sessionId}` });
      continue;
    }
    seen.add(session.sessionId);
    verifySession(session, problems);
  }
  verifyReceiptPrefix(pack, options.trustStore, problems);
  if ('signature' in signed) {
    const verdict = verifyJcsEnvelopeSignature(pack, signed.signature, options.trustStore);
    if (!verdict.ok) {
      problems.push({ code: verdict.code, detail: `披露包${verdict.detail}` });
    }
  }
  return { ok: problems.length === 0, problems };
}

/** 单会话复核：证书自洽 + 每条披露事件的包含证明。 */
function verifySession(
  session: DisclosurePackSession,
  problems: DisclosurePackProblem[],
): void {
  const certificate = session.certificate;
  // 形状守卫只保证了「对象存在」；字段语义在这里逐项核（外部 JSON 不受 TS 类型保护）。
  const certOk =
    typeof certificate === 'object' &&
    certificate !== null &&
    certificate.version === 1 &&
    certificate.sessionId === session.sessionId &&
    Number.isInteger(certificate.eventCount) &&
    certificate.eventCount >= 0 &&
    /^[0-9a-f]{64}$/u.test(certificate.eventRoot ?? '');
  if (!certOk) {
    problems.push({
      code:
        typeof certificate === 'object' && certificate !== null && typeof certificate.sessionId === 'string'
          ? 'SESSION_MISMATCH'
          : 'CERTIFICATE_INVALID',
      detail: `会话 ${session.sessionId} 的证书缺失、跨会话或字段非法`,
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
        detail: `会话 ${session.sessionId} 披露下标非法或重复：${String(index)}（证书承诺 ${String(certificate.eventCount)} 条）`,
      });
      continue;
    }
    disclosedIndex.add(index);
    if (item.event?.sessionId !== session.sessionId) {
      problems.push({
        code: 'SESSION_MISMATCH',
        detail: `会话 ${session.sessionId} 披露了其它会话的事件（下标 ${String(index)}）`,
      });
      continue;
    }
    const leaf = eventLeafHash(item.event);
    if (
      !verifyInclusion(leaf, item.proof) ||
      item.proof.root !== certificate.eventRoot ||
      item.proof.eventCount !== certificate.eventCount
    ) {
      problems.push({
        code: 'PROOF_INVALID',
        detail: `会话 ${session.sessionId} 下标 ${String(index)} 的包含证明不能锚定到证书根`,
      });
    }
  }
}

/** 回执前缀复核：链自身 + 每个证书绑定在前缀上的位置比对。 */
function verifyReceiptPrefix(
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
      detail: `${String(bindings.length)} 个证书绑定回执链，但包内无回执链前缀——绑定不可核对`,
    });
    return;
  }
  const chain = pack.receipts;
  if (chain.length > 0) {
    const issuerId = chain[0]!.payload.issuerId;
    const verdict = verifyAuditPack(
      { issuerId, exportedAt: pack.exportedAt, receipts: chain },
      trustStore,
    );
    if (!verdict.ok) {
      problems.push({
        code: 'RECEIPTS_INVALID',
        detail: `回执链前缀复核失败：${verdict.problems.map((problem) => problem.code).join(',')}`,
      });
    }
  }
  for (const session of pack.sessions) {
    const bound = session.certificate.receipt;
    if (bound === undefined) continue;
    if (bound.receiptCount < 0 || bound.receiptCount > chain.length) {
      problems.push({
        code: 'RECEIPT_BINDING_MISMATCH',
        detail: `会话 ${session.sessionId} 的证书绑定条数 ${String(bound.receiptCount)} 超出前缀长度 ${String(chain.length)}`,
      });
      continue;
    }
    if (bound.receiptCount === 0) {
      if (chain.length !== 0) {
        problems.push({
          code: 'RECEIPT_BINDING_MISMATCH',
          detail: `会话 ${session.sessionId} 的证书绑定空链，但前缀有 ${String(chain.length)} 条`,
        });
      }
      continue;
    }
    const atCount = chain[bound.receiptCount - 1]!;
    if (
      atCount.payload.issuerId !== bound.issuerId ||
      payloadHashOf(atCount.payload) !== bound.tailHash
    ) {
      problems.push({
        code: 'RECEIPT_BINDING_MISMATCH',
        detail: `会话 ${session.sessionId} 的证书链尾前缀与前缀第 ${String(bound.receiptCount)} 条不一致`,
      });
    }
  }
}

/** 形状守卫（fail-closed：语义检查只做结构，不裸解引用外部 JSON）。 */
function isPackShape(value: unknown): value is DisclosurePack {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record['kind'] === 'disclosure-pack' &&
    record['version'] === 1 &&
    typeof record['exportedAt'] === 'string' &&
    Array.isArray(record['sessions']) &&
    record['sessions'].every((session: unknown) => {
      if (typeof session !== 'object' || session === null) return false;
      const item = session as Record<string, unknown>;
      return (
        typeof item['sessionId'] === 'string' &&
        typeof item['certificate'] === 'object' &&
        item['certificate'] !== null &&
        Array.isArray(item['disclosed']) &&
        item['disclosed'].every(
          (entry: unknown) =>
            typeof entry === 'object' &&
            entry !== null &&
            typeof (entry as Record<string, unknown>)['event'] === 'object' &&
            (entry as Record<string, unknown>)['event'] !== null &&
            typeof (entry as Record<string, unknown>)['proof'] === 'object' &&
            (entry as Record<string, unknown>)['proof'] !== null,
        )
      );
    })
  );
}
