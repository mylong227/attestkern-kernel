/**
 * 执行图（M15）：多运行/子代理谱系的可验证结构。
 *
 * 构造：每个 run 生成一张执行证书（M14），边显式给出父会话在哪个事件里委派了子会话；
 * 整张图用与回执相同的 signer 签名。复核：逐节点验证书、逐边锚定委派事件、
 * 检查单根/无环/单父、最后验图签名。
 *
 * 诚实边界：
 *  - 边是**显式声明**的：内核不替宿主猜「哪个事件是委派」（payload 形状因工具而异）；
 *    给出 `delegationEventHash` 时，边被锚定到真实事件；不给出时只能靠图签名保证完整性。
 *  - 图签名防「事后增删节点/边」，但不防签发方整体重写一张新图（无 witness 时）。
 *
 * @maturity L1 — 结构/锚定/签名判据钉死；未实现跨图因果（图与图之间的引用）
 * @maturityEvidence tests/contract/executionGraph.test.ts
 */
import { createPublicKey, verify as cryptoVerify } from 'node:crypto';

import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import type { ReceiptSignature } from '../../contracts/ports/receipts/actionReceipt.ts';
import type {
  ExecutionGraph,
  ExecutionGraphEdge,
  ExecutionGraphNode,
  ExecutionGraphProblem,
  ExecutionGraphVerdict,
  SignedExecutionGraph,
} from '../../contracts/ports/receipts/executionGraph.ts';
import type { TrustStore } from './auditPack.ts';
import { eventLeafHash } from './eventMerkle.ts';
import { buildExecutionCertificate, verifyExecutionCertificate } from './executionCertificate.ts';
import { jcs } from './jcs.ts';
import type { ReceiptSigner } from './receiptChain.ts';

/** 单个运行输入（构建图用）。 */
export interface ExecutionGraphRun {
  readonly events: readonly SessionEvent[];
  readonly sessionId?: string | undefined;
  readonly receipt?:
    | { readonly issuerId: string; readonly receiptCount: number; readonly tailHash: string }
    | undefined;
}

/** 构建选项。 */
export interface BuildExecutionGraphOptions {
  readonly runs: readonly ExecutionGraphRun[];
  readonly edges: readonly ExecutionGraphEdge[];
  readonly issuedAt?: string | undefined;
}

/**
 * 构建执行图（逐 run 生成执行证书，不改动事件）。
 * @param options runs/edges/时间。
 * @returns 未签名图。
 */
export function buildExecutionGraph(options: BuildExecutionGraphOptions): ExecutionGraph {
  const nodes: ExecutionGraphNode[] = options.runs.map((run) => {
    const certificate = buildExecutionCertificate({
      events: run.events,
      ...(run.sessionId !== undefined ? { sessionId: run.sessionId } : {}),
      ...(run.receipt !== undefined ? { receipt: run.receipt } : {}),
      ...(options.issuedAt !== undefined ? { issuedAt: options.issuedAt } : {}),
    });
    return { sessionId: certificate.sessionId, certificate };
  });
  return {
    version: 1,
    nodes,
    edges: options.edges.map((edge) => ({ ...edge })),
    issuedAt: options.issuedAt ?? new Date().toISOString(),
  };
}

/**
 * 签名执行图（对 `JCS(graph)` 裸字节）。
 * @param graph 图。
 * @param signer 签名器。
 * @returns 已签名图。
 */
export async function signExecutionGraph(
  graph: ExecutionGraph,
  signer: ReceiptSigner,
): Promise<SignedExecutionGraph> {
  const value = await signer.sign(Buffer.from(jcs(graph), 'utf8'));
  return {
    graph,
    signature: {
      alg: signer.alg,
      kid: signer.kid,
      value: Buffer.from(value).toString('base64url'),
    },
  };
}

/** 复核选项。 */
export interface VerifyExecutionGraphOptions {
  readonly trustStore?: TrustStore | undefined;
}

/**
 * 离线复核执行图。
 * @param signed 已签名图（或未签名图）。
 * @param runs 每个会话的事件流（顺序不限；按 sessionId 建索引）。
 * @param options 信任根。
 * @returns 复核结论。
 */
export function verifyExecutionGraph(
  signed: SignedExecutionGraph | ExecutionGraph,
  runs: readonly { readonly events: readonly SessionEvent[] }[],
  options: VerifyExecutionGraphOptions = {},
): ExecutionGraphVerdict {
  const graph = 'graph' in signed ? signed.graph : signed;
  const problems: ExecutionGraphProblem[] = [];
  if (!isGraphShape(graph)) {
    return { ok: false, problems: [{ code: 'MALFORMED_GRAPH', detail: '图形状非法' }] };
  }
  const eventsBySession = new Map<string, readonly SessionEvent[]>();
  for (const run of runs) {
    const sessionId = run.events[0]?.sessionId;
    if (sessionId !== undefined) eventsBySession.set(sessionId, run.events);
  }

  // 节点：session 唯一 + 证书自洽
  const nodeIds = new Set<string>();
  for (const node of graph.nodes) {
    if (nodeIds.has(node.sessionId)) {
      problems.push({ code: 'DUPLICATE_SESSION', detail: `重复节点：${node.sessionId}` });
      continue;
    }
    nodeIds.add(node.sessionId);
    if (node.certificate.sessionId !== node.sessionId) {
      problems.push({
        code: 'NODE_CERTIFICATE_INVALID',
        detail: `节点 ${node.sessionId} 的证书 sessionId=${node.certificate.sessionId}`,
      });
      continue;
    }
    const events = eventsBySession.get(node.sessionId);
    if (events === undefined) {
      problems.push({
        code: 'NODE_CERTIFICATE_INVALID',
        detail: `缺少节点 ${node.sessionId} 的事件流，无法复核证书`,
      });
      continue;
    }
    const verdict = verifyExecutionCertificate(events, node.certificate);
    if (!verdict.ok) {
      problems.push({
        code: 'NODE_CERTIFICATE_INVALID',
        detail: `节点 ${node.sessionId} 证书复核失败：${verdict.problems.map((problem) => problem.code).join(',')}`,
      });
    }
  }

  // 边：端点存在、每个子节点至多一个父
  const parentOf = new Map<string, string>();
  for (const edge of graph.edges) {
    if (!nodeIds.has(edge.parentSessionId) || !nodeIds.has(edge.childSessionId)) {
      problems.push({
        code: 'MISSING_NODE',
        detail: `边 ${edge.parentSessionId} → ${edge.childSessionId} 引用了不存在的节点`,
      });
      continue;
    }
    if (edge.parentSessionId === edge.childSessionId) {
      problems.push({ code: 'CYCLE', detail: `自环：${edge.parentSessionId}` });
      continue;
    }
    if (parentOf.has(edge.childSessionId)) {
      problems.push({
        code: 'MULTIPLE_PARENTS',
        detail: `节点 ${edge.childSessionId} 有多个父：${parentOf.get(edge.childSessionId)!}, ${edge.parentSessionId}`,
      });
      continue;
    }
    parentOf.set(edge.childSessionId, edge.parentSessionId);
    if (edge.delegationEventHash !== undefined) {
      const parentEvents = eventsBySession.get(edge.parentSessionId) ?? [];
      const hit = parentEvents.find((event) => eventLeafHash(event) === edge.delegationEventHash);
      if (hit === undefined) {
        problems.push({
          code: 'DELEGATION_MISMATCH',
          detail: `父 ${edge.parentSessionId} 的事件流中没有哈希为 ${edge.delegationEventHash.slice(0, 12)}… 的委派事件`,
        });
      } else if (!jcs(hit.payload).includes(edge.childSessionId)) {
        problems.push({
          code: 'DELEGATION_MISMATCH',
          detail: `委派事件未提到子会话 ${edge.childSessionId}`,
        });
      }
    }
  }

  // 结构：单根 + 无环（Kahn）
  const roots = [...nodeIds].filter((sessionId) => !parentOf.has(sessionId));
  if (nodeIds.size > 0 && roots.length !== 1) {
    problems.push({
      code: 'NO_ROOT',
      detail: `执行图必须恰有一个根，实际 ${String(roots.length)} 个：${roots.join(', ')}`,
    });
  }
  const indegree = new Map<string, number>([...nodeIds].map((id) => [id, 0]));
  for (const child of parentOf.keys()) indegree.set(child, 1);
  const queue = [...nodeIds].filter((id) => (indegree.get(id) ?? 0) === 0);
  let visited = 0;
  while (queue.length > 0) {
    const current = queue.shift()!;
    visited += 1;
    for (const [child, parent] of parentOf) {
      if (parent !== current) continue;
      indegree.set(child, (indegree.get(child) ?? 1) - 1);
      if ((indegree.get(child) ?? 1) === 0) queue.push(child);
    }
  }
  if (visited !== nodeIds.size) {
    problems.push({ code: 'CYCLE', detail: '执行图存在环（Kahn 拓扑排序未覆盖全部节点）' });
  }

  if ('signature' in signed) {
    verifyGraphSignature(graph, signed.signature, options.trustStore, problems);
  }
  return { ok: problems.length === 0, problems };
}

/** 图形状守卫。 */
function isGraphShape(value: unknown): value is ExecutionGraph {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record['version'] === 1 &&
    Array.isArray(record['nodes']) &&
    Array.isArray(record['edges']) &&
    typeof record['issuedAt'] === 'string' &&
    record['nodes'].every((node: unknown) => {
      if (typeof node !== 'object' || node === null) return false;
      const item = node as Record<string, unknown>;
      return (
        typeof item['sessionId'] === 'string' &&
        typeof item['certificate'] === 'object' &&
        item['certificate'] !== null
      );
    })
  );
}

/** 图签名校验（缺信任根 ⇒ 如实标未证明）。 */
function verifyGraphSignature(
  graph: ExecutionGraph,
  signature: ReceiptSignature,
  trustStore: TrustStore | undefined,
  problems: ExecutionGraphProblem[],
): void {
  const keyMaterial = trustStore?.[signature.kid];
  if (keyMaterial === undefined) {
    problems.push({
      code: 'UNPROVEN_ORIGIN',
      detail: `图签名存在但信任根没有 kid=${signature.kid} 的公钥——来源未证明`,
    });
    return;
  }
  try {
    const key = createPublicKey(
      typeof keyMaterial === 'string' ? keyMaterial : Buffer.from(keyMaterial),
    );
    const valid = cryptoVerify(
      null,
      Buffer.from(jcs(graph), 'utf8'),
      key,
      Buffer.from(signature.value, 'base64url'),
    );
    if (!valid) {
      problems.push({ code: 'SIGNATURE_INVALID', detail: '图签名验证失败（图被改或签名不匹配）' });
    }
  } catch (error) {
    problems.push({
      code: 'SIGNATURE_INVALID',
      detail: `图验签异常：${error instanceof Error ? error.message : String(error)}`,
    });
  }
}
