import type { AgentIdentityClaims } from './agentIdentityClaims.ts';
import type { AgentAssertionVerifyOptions } from "./agentIdentityPort/agentAssertionVerifyOptions.ts";
export type { AgentAssertionVerifyOptions } from "./agentIdentityPort/agentAssertionVerifyOptions.ts";

/**
 * @beta
 * Agent 密码学身份端口。
 *
 * 所有方法 fail-closed：验签失败返回 `null`/`false`，绝不抛错谎称通过。
 */
export interface AgentIdentityPort {
  /** 运行时身份 id。 */
  runtimeId(): string;

  /** ssh-ed25519 格式公钥（参考 Rust `encode_ssh_ed25519_public_key`）。 */
  publicKeySsh(): string;

  // 私钥导出**不在此端口上**（2026-11-07 审计 P1）：
  // 本端口是运行期消费面（工具/协议/工作流都能拿到实例），把 `privateKeyPkcs8Base64()`
  // 开在这里等于给每个消费者一条私钥外带通道。持久化/迁移走
  // `Ed25519AgentIdentity.generateAgentKeyMaterial()`（生成侧的显式交付），或构造配置
  // `AgentIdentityConfig.privateKeyPkcs8Base64`（导入侧的一次性输入）。

  /** 对原始负载做 Ed25519 签名，返回 base64 签名。 */
  sign(payload: string): string;

  /** 验证原始负载的 base64 签名。 */
  verify(payload: string, signatureB64: string): boolean;

  /** 签一个任务断言，返回 base64url 序列化的信封（参考 Rust `authorization_header_for_agent_task`）。 */
  signAssertion(taskId: string): string;

  /**
   * 验一个任务断言信封，成功返回声明，失败/篡改/过期返回 null。
   *
   * 新鲜度缺省开（±5 分钟，`AgentAssertionVerifyOptions.maxAgeMs` 可调/`0` 关）：
   * 断言签名本身永不过期，没有时间窗就是可无限重放。
   */
  verifyAssertion(envelopeB64: string, options?: AgentAssertionVerifyOptions): AgentIdentityClaims | null;

  /** 形如 `AgentAssertion <envelope>` 的授权头（与参考镜像一致）。 */
  authorizationHeader(taskId: string): string;
}
