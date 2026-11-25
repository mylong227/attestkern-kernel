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
export type { BuildExecutionGraphOptions } from "./executionGraph/buildExecutionGraphOptions.ts";
export type { ExecutionGraphRun } from "./executionGraph/executionGraphRun.ts";
export { ExecutionGraphs } from "./executionGraph/executionGraphs.ts";
export type { VerifyExecutionGraphOptions } from "./executionGraph/verifyExecutionGraphOptions.ts";
