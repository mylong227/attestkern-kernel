/**
 * 执行图契约（M15）：多会话/子代理运行的**可验证谱系**。
 *
 * 一棵「运行树」= 节点（每次运行的执行证书）+ 边（父会话在哪个事件里委派了子会话）。
 * 离线复核可以回答：
 *  - 每个子运行的证书是否自洽（事件流完整、签名/回执绑定）；
 *  - 委派边是否真的出现在父事件流里（哈希锚定到具体事件）；
 *  - 结构是否是一棵树（单根、无环、每个子节点恰有一个父）；
 *  - 整张图是否由签发方签名（防止事后增删节点/边）。
 *
 * 这是「单次运行可复核」之上的多智能体能力：子代理/工作流产出的历史不能再被
 * 悄悄挪到别的父会话名下，也不能凭空多出一个「子运行」。
 */
import type { ExecutionGraphNode } from "./executionGraph/executionGraphNode.ts";
export type { ExecutionGraphEdge } from "./executionGraph/executionGraphEdge.ts";
export type { ExecutionGraphNode } from "./executionGraph/executionGraphNode.ts";
export type { ExecutionGraphProblem } from "./executionGraph/executionGraphProblem.ts";
export type { ExecutionGraphProblemCode } from "./executionGraph/executionGraphProblemCode.ts";
export type { ExecutionGraphVerdict } from "./executionGraph/executionGraphVerdict.ts";
export type { SignedExecutionGraph } from "./executionGraph/signedExecutionGraph.ts";

import type { ExecutionGraphEdge } from "./executionGraph/executionGraphEdge.ts";

/** 执行图（未签名）。 */
export interface ExecutionGraph {
  readonly version: 1;
  /** 所有节点（会话证书）；顺序不参与语义。 */
  readonly nodes: readonly ExecutionGraphNode[];
  /** 委派边（有向：父 → 子）。 */
  readonly edges: readonly ExecutionGraphEdge[];
  /** 签发时刻（ISO 8601）。 */
  readonly issuedAt: string;
}
