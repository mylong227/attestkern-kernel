/**
 * 审计包（M16）：离线复核的**单文件交付物**。
 *
 * 构造：逐会话生成（或复用）执行证书，回执链存在时把链尾绑进证书；可选把执行图一起打包；
 * 可选给整包签名。复核：`verifyAuditBundle` 一次跑完事件证书/回执链/执行图/整包签名。
 *
 * @maturity L1 — 逐层复核与篡改检出由契约判据钉死；未实现压缩/加密/分片传输
 * @maturityEvidence tests/contract/auditBundle.test.ts
 */
import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import type { ActionReceipt } from '../../contracts/ports/receipts/actionReceipt.ts';
import type {
  AuditBundle,
  AuditBundleProblem,
  AuditBundleSession,
  AuditBundleVerdict,
  SignedAuditBundle,
} from '../../contracts/ports/receipts/auditBundle.ts';
import type { ExecutionCertificate } from '../../contracts/ports/receipts/executionCertificate.ts';
import type { ExecutionGraph } from '../../contracts/ports/receipts/executionGraph.ts';
import type { AuditPack } from '../../contracts/ports/receipts/auditPack.ts';
import type { TrustStore } from './auditPack.ts';
import { verifyAuditPack } from './auditPack.ts';
import {
  buildExecutionCertificate,
  verifyExecutionCertificate,
} from './executionCertificate.ts';
import { verifyExecutionGraph } from './executionGraph.ts';
import { payloadHashOf, type ReceiptSigner } from './receiptChain.ts';
import { EnvelopeSignature } from './envelopeSignature.ts';
import { Shape } from '../util/shapeGuard.ts';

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
}

/** 已签名审计包。 */
export type { SignedAuditBundle } from '../../contracts/ports/receipts/auditBundle.ts';

/**
 * 构建审计包。
 * @param options runs/graph/时间。
 * @returns 未签名审计包。
 */
export const buildAuditBundle = (options: BuildAuditBundleOptions): AuditBundle => {
  const sessions: AuditBundleSession[] = options.runs.map((run) => {
    const receipt = receiptBindingOf(run.receipts);
    const certificate =
      run.certificate ??
      buildExecutionCertificate({
        events: run.events,
        ...(receipt !== undefined ? { receipt } : {}),
        ...(options.exportedAt !== undefined ? { issuedAt: options.exportedAt } : {}),
      });
    if (receipt !== undefined && certificate.receipt === undefined) {
      throw new Error(
        `会话 ${certificate.sessionId} 带回了回执链，但证书没有绑定链尾——` +
          '请用 buildExecutionCertificate({receipt}) 重建证书，或不要传 certificate',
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
  };
};

/**
 * 给审计包签名（对 `JCS(bundle)` 裸字节）。
 * @param bundle 审计包。
 * @param signer 签名器。
 * @returns 已签名审计包。
 */
export const signAuditBundle = async (
  bundle: AuditBundle,
  signer: ReceiptSigner,
): Promise<SignedAuditBundle> => {
  return { bundle, signature: await EnvelopeSignature.sign(bundle, signer) };
};

/** 审计包内容摘要（hex；供外部锚定/公告）。 */
export const auditBundleDigest = (bundle: AuditBundle): string => EnvelopeSignature.digest(bundle);

/** 复核选项。 */
export interface VerifyAuditBundleOptions {
  readonly trustStore?: TrustStore | undefined;
}

/**
 * 离线复核审计包（事件证书 → 回执链 → 执行图 → 整包签名）。
 * @param signed 已签名包（或未签名包）。
 * @param options 信任根。
 * @returns 复核结论。
 */
export const verifyAuditBundle = (
  signed: SignedAuditBundle | AuditBundle,
  options: VerifyAuditBundleOptions = {},
): AuditBundleVerdict => {
  const bundle = 'bundle' in signed ? signed.bundle : signed;
  const problems: AuditBundleProblem[] = [];
  if (!isBundleShape(bundle)) {
    return { ok: false, problems: [{ code: 'MALFORMED_BUNDLE', detail: '审计包形状非法' }] };
  }
  const seen = new Set<string>();
  for (const session of bundle.sessions) {
    if (seen.has(session.sessionId)) {
      problems.push({ code: 'DUPLICATE_SESSION', detail: `重复会话：${session.sessionId}` });
      continue;
    }
    seen.add(session.sessionId);
    verifySession(session, bundle, options, problems);
  }
  verifyGlobalReceipts(bundle, options.trustStore, problems);
  verifyGraph(bundle, seen, options.trustStore, problems);
  if ('signature' in signed) {
    const verdict = EnvelopeSignature.verify(bundle, signed.signature, options.trustStore);
    if (!verdict.ok) {
      problems.push({ code: verdict.code, detail: `审计包${verdict.detail}` });
    }
  }
  return { ok: problems.length === 0, problems };
};

/** 单会话复核：事件↔证书 + 会话内回执链 + 全局链前缀绑定。 */
const verifySession = (
  session: AuditBundleSession,
  bundle: AuditBundle,
  options: VerifyAuditBundleOptions,
  problems: AuditBundleProblem[],
): void => {
  if (session.events.some((event) => event.sessionId !== session.sessionId)) {
    problems.push({
      code: 'SESSION_MISMATCH',
      detail: `会话 ${session.sessionId} 的事件流含其它会话事件`,
    });
  }
  const certificateVerdict = verifyExecutionCertificate(session.events, session.certificate);
  if (!certificateVerdict.ok) {
    problems.push({
      code: 'CERTIFICATE_INVALID',
      detail: `会话 ${session.sessionId} 证书复核失败：${certificateVerdict.problems
        .map((problem) => problem.code)
        .join(',')}`,
    });
  }
  if (session.receipts !== undefined) {
    verifySessionReceipts(session.receipts, session, bundle.exportedAt, options.trustStore, problems);
  }
  // 包级全局链：证书绑定的是「签发时的链尾前缀」，按 count 取链中回执比对。
  verifyGlobalBinding(session, bundle.receipts, problems);
};

/** 会话内回执链：绑定一致性 + 包级复核（含验签）。 */
const verifySessionReceipts = (
  receipts: readonly ActionReceipt[],
  session: AuditBundleSession,
  exportedAt: string,
  trustStore: TrustStore | undefined,
  problems: AuditBundleProblem[],
): void => {
  const binding = receiptBindingOf(receipts);
  if (binding === undefined || session.certificate.receipt === undefined) {
    problems.push({
      code: 'RECEIPT_BINDING_MISMATCH',
      detail: `会话 ${session.sessionId} 带回执但证书未绑定链尾`,
    });
  } else if (
    binding.issuerId !== session.certificate.receipt.issuerId ||
    binding.receiptCount !== session.certificate.receipt.receiptCount ||
    binding.tailHash !== session.certificate.receipt.tailHash
  ) {
    problems.push({
      code: 'RECEIPT_BINDING_MISMATCH',
      detail: `会话 ${session.sessionId} 的回执链尾与证书绑定不一致`,
    });
  }
  const pack: AuditPack = {
    issuerId: binding?.issuerId ?? session.certificate.receipt?.issuerId ?? 'unknown',
    exportedAt,
    receipts,
  };
  const receiptVerdict = verifyAuditPack(
    pack,
    trustStore,
    binding !== undefined ? binding : undefined,
  );
  if (!receiptVerdict.ok) {
    problems.push({
      code: 'RECEIPTS_INVALID',
      detail: `会话 ${session.sessionId} 回执链复核失败：${receiptVerdict.problems
        .map((problem) => problem.code)
        .join(',')}`,
    });
  }
};

/** 全局链绑定：证书的「签发时链尾前缀」在全局链中的位置比对。 */
const verifyGlobalBinding = (
  session: AuditBundleSession,
  globalReceipts: readonly ActionReceipt[] | undefined,
  problems: AuditBundleProblem[],
): void => {
  const bound = session.certificate.receipt;
  if (bound === undefined || globalReceipts === undefined) return;
  const chain = globalReceipts;
  if (bound.receiptCount < 0 || bound.receiptCount > chain.length) {
    problems.push({
      code: 'RECEIPT_BINDING_MISMATCH',
      detail: `会话 ${session.sessionId} 的证书绑定条数 ${String(bound.receiptCount)} 超出全局链长度 ${String(chain.length)}`,
    });
  } else if (bound.receiptCount === 0) {
    if (chain.length !== 0) {
      problems.push({
        code: 'RECEIPT_BINDING_MISMATCH',
        detail: `会话 ${session.sessionId} 的证书绑定空链，但全局链有 ${String(chain.length)} 条`,
      });
    }
  } else {
    const atCount = chain[bound.receiptCount - 1]!;
    if (
      atCount.payload.issuerId !== bound.issuerId ||
      payloadHashOf(atCount.payload) !== bound.tailHash
    ) {
      problems.push({
        code: 'RECEIPT_BINDING_MISMATCH',
        detail: `会话 ${session.sessionId} 的证书链尾前缀与全局链第 ${String(bound.receiptCount)} 条不一致`,
      });
    }
  }
};

/** 包级全局回执链复核（含验签）。 */
const verifyGlobalReceipts = (
  bundle: AuditBundle,
  trustStore: TrustStore | undefined,
  problems: AuditBundleProblem[],
): void => {
  if (bundle.receipts === undefined || bundle.receipts.length === 0) return;
  const issuerId = bundle.receipts[0]!.payload.issuerId;
  const receiptVerdict = verifyAuditPack(
    { issuerId, exportedAt: bundle.exportedAt, receipts: bundle.receipts },
    trustStore,
  );
  if (!receiptVerdict.ok) {
    problems.push({
      code: 'RECEIPTS_INVALID',
      detail: `全局回执链复核失败：${receiptVerdict.problems
        .map((problem) => problem.code)
        .join(',')}`,
    });
  }
};

/** 执行图复核：节点会话必须在包内 + 图结构/签名。 */
const verifyGraph = (
  bundle: AuditBundle,
  seen: ReadonlySet<string>,
  trustStore: TrustStore | undefined,
  problems: AuditBundleProblem[],
): void => {
  if (bundle.graph === undefined) return;
  const graphSessions = new Set(bundle.graph.nodes.map((node) => node.sessionId));
  const missing = [...graphSessions].filter((sessionId) => !seen.has(sessionId));
  if (missing.length > 0) {
    problems.push({
      code: 'GRAPH_INVALID',
      detail: `执行图引用了审计包中不存在的会话：${missing.join(', ')}`,
    });
  }
  const graphVerdict = verifyExecutionGraph(
    bundle.graph,
    bundle.sessions.map((session) => ({ events: session.events })),
    trustStore !== undefined ? { trustStore } : {},
  );
  if (!graphVerdict.ok) {
    problems.push({
      code: 'GRAPH_INVALID',
      detail: `执行图复核失败：${graphVerdict.problems.map((problem) => problem.code).join(',')}`,
    });
  }
};

/** 从回执链推导证书绑定。 */
const receiptBindingOf = (
  receipts: readonly ActionReceipt[] | undefined,
): { issuerId: string; receiptCount: number; tailHash: string } | undefined => {
  if (receipts === undefined || receipts.length === 0) return undefined;
  const first = receipts[0]!;
  const last = receipts.at(-1)!;
  return {
    issuerId: first.payload.issuerId,
    receiptCount: receipts.length,
    tailHash: payloadHashOf(last.payload),
  };
};

/** 审计包形状（schema 即类型表；结构与判定的对齐由 M16 契约判据钉死）。 */
const bundleShape = Shape.objectOf({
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
const isBundleShape = (value: unknown): value is AuditBundle => bundleShape(value);
