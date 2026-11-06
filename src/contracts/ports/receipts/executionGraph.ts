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
import type { ReceiptSignature } from './actionReceipt.ts';
import type { ExecutionCertificate } from './executionCertificate.ts';

/** 图节点：一次运行（会话）及其执行证书。 */
export interface ExecutionGraphNode {
  /** 会话 id（与证书一致）。 */
  readonly sessionId: string;
  /** 该会话的执行证书（未签名；图的签名覆盖整张图）。 */
  readonly certificate: ExecutionCertificate;
}

/** 委派边：父会话的某个事件里产生了子会话。 */
export interface ExecutionGraphEdge {
  readonly parentSessionId: string;
  readonly childSessionId: string;
  /**
   * 父事件流中「委派事件」的叶子哈希（可选但强烈建议）。
   * 给出时复核器会在父事件里找同一哈希——把边锚定到具体事件，防止事后编造边。
   */
  readonly delegationEventHash?: string | undefined;
}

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

/** 已签名执行图（对 `JCS(graph)` 签名）。 */
export interface SignedExecutionGraph {
  readonly graph: ExecutionGraph;
  readonly signature: ReceiptSignature;
}

/** 图复核问题码。 */
export type ExecutionGraphProblemCode =
  | 'MALFORMED_GRAPH'
  | 'DUPLICATE_SESSION'
  | 'NODE_CERTIFICATE_INVALID'
  | 'MISSING_NODE'
  | 'MULTIPLE_PARENTS'
  | 'CYCLE'
  | 'NO_ROOT'
  | 'DELEGATION_MISMATCH'
  | 'SIGNATURE_INVALID'
  | 'UNPROVEN_ORIGIN';

/** 图复核问题。 */
export interface ExecutionGraphProblem {
  readonly code: ExecutionGraphProblemCode;
  readonly detail: string;
}

/** 图复核结论。 */
export interface ExecutionGraphVerdict {
  readonly ok: boolean;
  readonly problems: readonly ExecutionGraphProblem[];
}
