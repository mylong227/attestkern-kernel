/**
 * 执行证书（M14）：proof-carrying execution 的内核侧实现。
 *
 * ## 研究问题
 *
 * 现有回执链证明「每个动作被记录并被签发」，但离线收证方仍要问三个问题：
 *  1. 我拿到的事件流是否**完整**（有没有被删中间/尾部）？
 *  2. 顺序是否就是签发时的顺序？
 *  3. 某一条事件是否属于这次运行（不必拿到整份日志）？
 *
 * ## 构造
 *
 * - `eventRoot = Merkle(JCS-normalized events)`（叶子/内部域分离 + 奇数上提）；
 * - 证书绑定 `{sessionId, eventCount, eventRoot}`，可选绑定回执链
 *   `{issuerId, receiptCount, tailHash}` 与工具面摘要；
 * - 签发方用与回执相同的 signer 对 `JCS(certificate)` 签名（经 `EnvelopeSignature.sign`）；
 * - 收证方重算 Merkle 根/条数/会话，验签（有信任根时），并可用包含证明做单事件溯源。
 *
 * ## 安全边界（如实）
 *
 * - 哈希碰撞抵抗 ⇒ 改事件、删事件、换顺序都会改变根；
 * - 回执链尾绑定 ⇒ 事件流与「动作级签名链」互相咬合，不能只伪造一边；
 * - **不能**证明事件内容本身为真（那要靠审批/工具输出签名/外部锚定）；
 * - 没有 witness cosign / 时间戳时，签发方仍可整体重写一份自洽的新历史。
 *
 * @maturity L1 — 构造与篡改检出由契约/属性判据钉死；外部 witness 未实现
 * @maturityEvidence tests/contract/executionCertificate.test.ts
 */

export type { BuildExecutionCertificateOptions } from "./executionCertificate/buildExecutionCertificateOptions.ts";
export { ExecutionCertificates } from "./executionCertificate/executionCertificates.ts";
export type { VerifyExecutionCertificateOptions } from "./executionCertificate/verifyExecutionCertificateOptions.ts";
