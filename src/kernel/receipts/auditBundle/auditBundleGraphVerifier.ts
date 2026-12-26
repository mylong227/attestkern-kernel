import type { AuditBundle, AuditBundleProblem } from '../../../contracts/ports/receipts/auditBundle.ts';
import type { ExecutionGraph } from '../../../contracts/ports/receipts/executionGraph.ts';
import type { SignedExecutionGraph } from '../../../contracts/ports/receipts/executionGraph/signedExecutionGraph.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import type { TrustStore } from '../auditPack/trustStore.ts';
import type { ExecutionGraphs } from '../executionGraph/executionGraphs.ts';

/** 将执行图签名复核结果与包内会话归属合并，形状错误时禁止继续读取节点。 */
export class AuditBundleGraphVerifier {
  public constructor(
    private readonly graphs: Pick<typeof ExecutionGraphs, 'verify'>,
    private readonly trustStore: TrustStore | undefined,
  ) {}

  public verify(
    bundle: AuditBundle,
    seen: ReadonlySet<string>,
    problems: AuditBundleProblem[],
  ): { readonly claims: number; readonly checked: number } {
    if (bundle.graph === undefined) return { claims: 0, checked: 0 };
    const graphVerdict = this.graphs.verify(
      bundle.graph,
      bundle.sessions.map((session) => ({ events: session.events })),
      this.trustStore !== undefined ? { trustStore: this.trustStore } : {},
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
    const missing = [...AuditBundleGraphVerifier.graphNodeIdsOf(bundle.graph)].filter(
      (sessionId) => !seen.has(sessionId),
    );
    if (missing.length > 0) {
      problems.push({
        code: 'GRAPH_INVALID',
        detail: `执行图引用了审计包中不存在的会话：${String(missing.join(', '))}`,
      });
    }
    return {
      claims: AuditBundleGraphVerifier.hasGraphEnvelope(bundle.graph) ? 1 : 0,
      checked: graphVerdict.signatureChecked ? 1 : 0,
    };
  }

  /** 图节点会话 id（信封形态先解包；调用前已确认形状合法）。 */
  private static graphNodeIdsOf(value: unknown): readonly string[] {
    const graph = AuditBundleGraphVerifier.hasGraphEnvelope(value)
      ? (value as SignedExecutionGraph).graph
      : (value as ExecutionGraph);
    return graph.nodes.map((node) => node.sessionId);
  }

  /** 图是否是已签名信封（`{graph, signature}`）；外部嵌入方可传信封形态。 */
  private static hasGraphEnvelope(value: unknown): boolean {
    return Shape.isObject(value) && Object.hasOwn(value, 'graph');
  }
}
