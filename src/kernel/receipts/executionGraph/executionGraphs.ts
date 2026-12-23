import type { ExecutionGraph, ExecutionGraphNode, ExecutionGraphProblem, ExecutionGraphVerdict } from '../../../contracts/ports/receipts/executionGraph.ts';
import type { SignedExecutionGraph } from '../../../contracts/ports/receipts/executionGraph/signedExecutionGraph.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { EnvelopeSignature } from "../envelopeSignature.ts";
import { EventMerkle } from "../eventMerkle.ts";
import { ExecutionCertificates } from '../executionCertificate/executionCertificates.ts';
import type { BuildExecutionGraphOptions } from "../executionGraph/buildExecutionGraphOptions.ts";
import type { VerifyExecutionGraphOptions } from "../executionGraph/verifyExecutionGraphOptions.ts";
import type { ReceiptSigner } from "../receiptChain.ts";

/** 执行图谱系领域类（纯静态：构建/签名/结构复核的唯一实现）。 */
export class ExecutionGraphs {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /** 图形状（schema 即类型表；边/节点的语义复核在 verify）。 */
  private static readonly graphShape = Shape.objectOf({
    version: Shape.literal(1),
    nodes: Shape.arrayOf(Shape.objectOf({ sessionId: Shape.isString, certificate: Shape.isObject })),
    // R4/p04-3：边字段**逐个**守卫（旧 `arrayOf(isObject)` 让 `delegationEventHash: 42`
    // 走到 `.slice()` 抛裸 TypeError——公开复核器必须回问题码，不能把客户端错误变 500）。
    edges: Shape.arrayOf(
      Shape.objectOf({
        parentSessionId: Shape.isString,
        childSessionId: Shape.isString,
        delegationEventHash: Shape.optional(Shape.isString),
      }),
    ),
    issuedAt: Shape.isString,
  });

  /** 签名块形状（`ReceiptSignature`：alg/kid/value 必填，version 可选）。 */
  private static readonly signatureShape = Shape.objectOf({
    alg: Shape.literal('EdDSA', 'ES256'),
    kid: Shape.isString,
    value: Shape.isString,
    version: Shape.optional(Shape.literal(1, 2)),
  });

  /** 信封形态（`{graph, signature}`）判别：`graph` 键存在即按信封处理。 */
  private static hasEnvelopeShape(value: unknown): boolean {
    return Shape.isObject(value) && Object.hasOwn(value, 'graph');
  }

  /** 签名块形状守卫。 */
  private static isSignatureShape(value: unknown): boolean {
    return ExecutionGraphs.signatureShape(value);
  }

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
   *
   * R4/p02-4：结论带 `signatureChecked` 轴（与 executionCertificate/auditBundle 同口径）——
   * 「图没验签」与「验过且有效」不再共用同一个 `ok`。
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
    // R4/p04-3：公开入口对「过顶层守卫但嵌套材料畸形」的输入不得抛裸 TypeError。
    // 签名块形态先判（旧实现直接读 `signature.kid`：`signature:null` 立即 TypeError）；
    // 图本身由 graphShape 判（边字段在内层逐个守卫）。
    const hasEnvelope = ExecutionGraphs.hasEnvelopeShape(signed);
    const graph = hasEnvelope ? (signed as SignedExecutionGraph).graph : (signed as ExecutionGraph);
    const problems: ExecutionGraphProblem[] = [];
    if (!ExecutionGraphs.isGraphShape(graph)) {
      return { ok: false, signatureChecked: false, problems: [{ code: 'MALFORMED_GRAPH', detail: `图形状非法` }] };
    }
    if (hasEnvelope && !ExecutionGraphs.isSignatureShape((signed as SignedExecutionGraph).signature)) {
      return {
        ok: false,
        signatureChecked: false,
        problems: [{ code: 'MALFORMED_GRAPH', detail: `图签名块形状非法（alg/kid/value 缺失或类型不符）` }],
      };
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
        problems.push({ code: 'DUPLICATE_SESSION', detail: `重复节点：${String(node.sessionId)}` });
        continue;
      }
      nodeIds.add(node.sessionId);
      if (node.certificate.sessionId !== node.sessionId) {
        problems.push({
          code: 'NODE_CERTIFICATE_INVALID',
          detail: `节点 ${String(node.sessionId)} 的证书 sessionId=${String(node.certificate.sessionId)}`,
        });
        continue;
      }
      const events = eventsBySession.get(node.sessionId);
      if (events === undefined) {
        problems.push({
          code: 'NODE_CERTIFICATE_INVALID',
          detail: `缺少节点 ${String(node.sessionId)} 的事件流，无法复核证书`,
        });
        continue;
      }
      const verdict = ExecutionCertificates.verify(events, node.certificate);
      if (!verdict.ok) {
        problems.push({
          code: 'NODE_CERTIFICATE_INVALID',
          detail: `节点 ${String(node.sessionId)} 证书复核失败：${String(verdict.problems.map((problem) => problem.code).join(','))}`,
        });
      }
    }

    // 边：端点存在、每个子节点至多一个父
    const parentOf = new Map<string, string>();
    for (const edge of graph.edges) {
      if (!nodeIds.has(edge.parentSessionId) || !nodeIds.has(edge.childSessionId)) {
        problems.push({
          code: 'MISSING_NODE',
          detail: `边 ${String(edge.parentSessionId)} → ${String(edge.childSessionId)} 引用了不存在的节点`,
        });
        continue;
      }
      if (edge.parentSessionId === edge.childSessionId) {
        problems.push({ code: 'CYCLE', detail: `自环：${String(edge.parentSessionId)}` });
        continue;
      }
      if (parentOf.has(edge.childSessionId)) {
        problems.push({
          code: 'MULTIPLE_PARENTS',
          detail: `节点 ${String(edge.childSessionId)} 有多个父：${String(parentOf.get(edge.childSessionId)!)}, ${String(edge.parentSessionId)}`,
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
            detail: `父 ${String(edge.parentSessionId)} 的事件流中没有哈希为 ${String(edge.delegationEventHash.slice(0, 12))}… 的委派事件`,
          });
        } else if (!ExecutionGraphs.mentionsSession(hit.payload, edge.childSessionId)) {
          problems.push({
            code: 'DELEGATION_MISMATCH',
            detail: `委派事件未提到子会话 ${String(edge.childSessionId)}`,
          });
        }
      }
    }

    // 结构：单根 + 无环（Kahn）
    const roots = [...nodeIds].filter((sessionId) => !parentOf.has(sessionId));
    if (nodeIds.size > 0 && roots.length !== 1) {
      problems.push({
        code: 'NO_ROOT',
        detail: `执行图必须恰有一个根，实际 ${String(roots.length)} 个：${String(roots.join(', '))}`,
      });
    }
    const indegree = new Map<string, number>([...nodeIds].map((id) => [id, 0]));
    for (const child of parentOf.keys()) indegree.set(child, 1);
    const queue = [...nodeIds].filter((id) => indegree.get(id)! === 0);
    let visited = 0;
    while (queue.length > 0) {
      const current = queue.shift()!;
      visited += 1;
      for (const [child, parent] of parentOf) {
        if (parent !== current) continue;
        indegree.set(child, indegree.get(child)! - 1);
        if (indegree.get(child)! === 0) queue.push(child);
      }
    }
    if (visited !== nodeIds.size) {
      problems.push({ code: 'CYCLE', detail: `执行图存在环（Kahn 拓扑排序未覆盖全部节点）` });
    }

    let signatureChecked = false;
    if (hasEnvelope) {
      const envelope = signed as SignedExecutionGraph;
      // 「检查过」只认「有签名且信任根含该 kid」（与证书复核同口径）；没查绝不说成查过。
      signatureChecked = options.trustStore?.[envelope.signature.kid] !== undefined;
      const verdict = EnvelopeSignature.verify(graph, envelope.signature, options.trustStore);
      if (!verdict.ok) {
        problems.push({ code: verdict.code, detail: `图${String(verdict.detail)}` });
      }
    }
    return { ok: problems.length === 0, signatureChecked, problems };
  }

  /**
   * 载荷是否**结构化地**提到了子会话：递归检查字符串值是否与 `childSessionId` 完全相等。
   *
   * 2026-12-12 CR2 M11：旧实现用 JCS 子串包含（`sess-1` 会命中 `sess-10`），
   * 任意备注/路径里出现该子串就能放过一条伪造的委派边。
   * @param value 事件载荷（可嵌套）。
   * @param childSessionId 子会话 id。
   * @param depth 递归深度（防病态结构）。
   * @returns 存在完全相等的字符串值时为 true。
   */
  private static mentionsSession(value: unknown, childSessionId: string, depth = 0): boolean {
    if (depth > 8) return false;
    if (typeof value === 'string') return value === childSessionId;
    if (Array.isArray(value)) {
      return value.some((entry) => ExecutionGraphs.mentionsSession(entry, childSessionId, depth + 1));
    }
    if (value !== null && typeof value === 'object') {
      return Object.values(value).some((entry) =>
        ExecutionGraphs.mentionsSession(entry, childSessionId, depth + 1),
      );
    }
    return false;
  }

  /** 图形状守卫。 */
  private static isGraphShape(value: unknown): value is ExecutionGraph {
    return ExecutionGraphs.graphShape(value);
  }
}
