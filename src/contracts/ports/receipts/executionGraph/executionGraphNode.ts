import type { ExecutionCertificate } from "../executionCertificate.ts";

/** 图节点：一次运行（会话）及其执行证书。 */
export interface ExecutionGraphNode {
  /** 会话 id（与证书一致）。 */
  readonly sessionId: string;
  /** 该会话的执行证书（未签名；图的签名覆盖整张图）。 */
  readonly certificate: ExecutionCertificate;
}
