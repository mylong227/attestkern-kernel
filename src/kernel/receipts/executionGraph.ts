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
import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import type {
  ExecutionGraph,
  ExecutionGraphEdge,
  ExecutionGraphNode,
  ExecutionGraphProblem,
  ExecutionGraphVerdict,
  SignedExecutionGraph,
} from '../../contracts/ports/receipts/executionGraph.ts';
import type { TrustStore } from './auditPack.ts';
import { EventMerkle } from './eventMerkle.ts';
import { ExecutionCertificates } from './executionCertificate.ts';
import { EnvelopeSignature } from './envelopeSignature.ts';
import { Shape } from '../util/shapeGuard.ts';
import { Jcs } from './jcs.ts';
import type { ReceiptSigner } from './receiptChain.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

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

/** 复核选项。 */
export interface VerifyExecutionGraphOptions {
  readonly trustStore?: TrustStore | undefined;
}

/** 执行图谱系领域类（纯静态：构建/签名/结构复核的唯一实现）。 */
export class ExecutionGraphs {
  private constructor() {}

  /** 图形状（schema 即类型表；边/节点的语义复核在 verify）。 */
  private static readonly graphShape = Shape.objectOf({
    version: Shape.literal(1),
    nodes: Shape.arrayOf(Shape.objectOf({ sessionId: Shape.isString, certificate: Shape.isObject })),
    edges: Shape.arrayOf(Shape.isObject),
    issuedAt: Shape.isString,
  });

  /**
   * 构建执行图（逐 run 生成执行证书，不改动事件）。
   * @param options runs/edges/时间。
   * @returns 未签名图。
   */
  public static build(options: BuildExecutionGraphOptions): ExecutionGraph {
    const nodes: ExecutionGraphNode[] = options.runs.map((run) => {
      const certificate = ExecutionCertificates.build({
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
  public static async sign(graph: ExecutionGraph, signer: ReceiptSigner): Promise<SignedExecutionGraph> {
    return { graph, signature: await EnvelopeSignature.sign(graph, signer) };
  }

  /**
   * 离线复核执行图。
   * @param signed 已签名图（或未签名图）。
   * @param runs 每个会话的事件流（顺序不限；按 sessionId 建索引）。
   * @param options 信任根。
   * @returns 复核结论。
   */
  public static verify(
    signed: SignedExecutionGraph | ExecutionGraph,
    runs: readonly { readonly events: readonly SessionEvent[] }[],
    options: VerifyExecutionGraphOptions = {},
  ): ExecutionGraphVerdict {
    const graph = 'graph' in signed ? signed.graph : signed;
    const problems: ExecutionGraphProblem[] = [];
    if (!ExecutionGraphs.isGraphShape(graph)) {
      return { ok: false, problems: [{ code: 'MALFORMED_GRAPH', detail: KernelTexts.get('executionGraph.verify.detail.1') }] };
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
        problems.push({ code: 'DUPLICATE_SESSION', detail: KernelTexts.get('executionGraph.verify.detail.2', { arg0: String(node.sessionId) }) });
        continue;
      }
      nodeIds.add(node.sessionId);
      if (node.certificate.sessionId !== node.sessionId) {
        problems.push({
          code: 'NODE_CERTIFICATE_INVALID',
          detail: KernelTexts.get('executionGraph.verify.detail.3', { arg0: String(node.sessionId), arg1: String(node.certificate.sessionId) }),
        });
        continue;
      }
      const events = eventsBySession.get(node.sessionId);
      if (events === undefined) {
        problems.push({
          code: 'NODE_CERTIFICATE_INVALID',
          detail: KernelTexts.get('executionGraph.verify.detail.4', { arg0: String(node.sessionId) }),
        });
        continue;
      }
      const verdict = ExecutionCertificates.verify(events, node.certificate);
      if (!verdict.ok) {
        problems.push({
          code: 'NODE_CERTIFICATE_INVALID',
          detail: KernelTexts.get('executionGraph.verify.detail.5', { arg0: String(node.sessionId), arg1: String(verdict.problems.map((problem) => problem.code).join(',')) }),
        });
      }
    }

    // 边：端点存在、每个子节点至多一个父
    const parentOf = new Map<string, string>();
    for (const edge of graph.edges) {
      if (!nodeIds.has(edge.parentSessionId) || !nodeIds.has(edge.childSessionId)) {
        problems.push({
          code: 'MISSING_NODE',
          detail: KernelTexts.get('executionGraph.verify.detail.6', { arg0: String(edge.parentSessionId), arg1: String(edge.childSessionId) }),
        });
        continue;
      }
      if (edge.parentSessionId === edge.childSessionId) {
        problems.push({ code: 'CYCLE', detail: KernelTexts.get('executionGraph.verify.detail.7', { arg0: String(edge.parentSessionId) }) });
        continue;
      }
      if (parentOf.has(edge.childSessionId)) {
        problems.push({
          code: 'MULTIPLE_PARENTS',
          detail: KernelTexts.get('executionGraph.verify.detail.8', { arg0: String(edge.childSessionId), arg1: String(parentOf.get(edge.childSessionId)!), arg2: String(edge.parentSessionId) }),
        });
        continue;
      }
      parentOf.set(edge.childSessionId, edge.parentSessionId);
      if (edge.delegationEventHash !== undefined) {
        const parentEvents = eventsBySession.get(edge.parentSessionId) ?? [];
        const hit = parentEvents.find((event) => EventMerkle.leafHash(event) === edge.delegationEventHash);
        if (hit === undefined) {
          problems.push({
            code: 'DELEGATION_MISMATCH',
            detail: KernelTexts.get('executionGraph.verify.detail.9', { arg0: String(edge.parentSessionId), arg1: String(edge.delegationEventHash.slice(0, 12)) }),
          });
        } else if (!Jcs.serialize(hit.payload).includes(edge.childSessionId)) {
          problems.push({
            code: 'DELEGATION_MISMATCH',
            detail: KernelTexts.get('executionGraph.verify.detail.10', { arg0: String(edge.childSessionId) }),
          });
        }
      }
    }

    // 结构：单根 + 无环（Kahn）
    const roots = [...nodeIds].filter((sessionId) => !parentOf.has(sessionId));
    if (nodeIds.size > 0 && roots.length !== 1) {
      problems.push({
        code: 'NO_ROOT',
        detail: KernelTexts.get('executionGraph.verify.detail.11', { arg0: String(roots.length), arg1: String(roots.join(', ')) }),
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
      problems.push({ code: 'CYCLE', detail: KernelTexts.get('executionGraph.verify.detail.12') });
    }

    if ('signature' in signed) {
      const verdict = EnvelopeSignature.verify(graph, signed.signature, options.trustStore);
      if (!verdict.ok) {
        problems.push({ code: verdict.code, detail: KernelTexts.get('executionGraph.verify.detail.13', { arg0: String(verdict.detail) }) });
      }
    }
    return { ok: problems.length === 0, problems };
  }

  /** 图形状守卫。 */
  private static isGraphShape(value: unknown): value is ExecutionGraph {
    return ExecutionGraphs.graphShape(value);
  }
}
