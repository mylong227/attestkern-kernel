/**
 * Ed25519 Agent 身份适配器（#S33，自研身份核心）。
 *
 * 无第三方依赖：仅用 Node 内置 `node:crypto`。Ed25519 由 Node 原生支持，无需任何运行时包。
 * 密钥以 PKCS#8 der base64 持久化（与参考 Rust 的 `private_key_pkcs8_base64` 同构），
 * 公钥以 ssh-ed25519 字符串编码（与参考 `encode_ssh_ed25519_public_key` 同构）。
 */
import {
createPrivateKey,
createPublicKey,
sign as cryptoSign,
verify as cryptoVerify,
generateKeyPairSync,
randomBytes,
type KeyObject,
} from 'node:crypto';
import type { AgentAssertionVerifyOptions, AgentIdentityPort } from '../../../contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import type { AgentIdentityClaims } from '../../../contracts/ports/runtime/agentIdentity/agentIdentityClaims.ts';
import type { AgentIdentityConfig } from '../../../contracts/ports/runtime/agentIdentity/agentIdentityConfig.ts';
import type { AgentAssertionEnvelope } from "./ed25519AgentIdentity/agentAssertionEnvelope.ts";

/** 密钥派生上下文（参考 Rust `AGENT_IDENTITY_KEY_DERIVATION_CONTEXT`）。 */
const KEY_DERIVATION_CONTEXT = 'attestkern-agent-identity-ed25519-v1';

/** Ed25519 公钥原始字节长度。 */
const ED25519_PUBLIC_BYTES = 32;

/** 断言新鲜度缺省窗（±5 分钟；`maxAgeMs: 0` 显式关闭）。 */
const AgentAssertionDefaultMaxAgeMs = 5 * 60 * 1000;

/**
 * @beta
 */
export class Ed25519AgentIdentity implements AgentIdentityPort {
  /** 运行时身份 id（显式配置或自动生成的 `attestkern-<hex>`）。 */
  private readonly runtime: string;
  /** Ed25519 私钥（来自配置导入或现场生成）。 */
  private readonly privateKey: KeyObject;
  /** 由私钥推导的公钥（验签与 ssh 编码用）。 */
  private readonly publicKey: KeyObject;

  /**
   * 构造身份：优先导入配置中的 PKCS#8 私钥以复用同一身份；未提供则现场生成新密钥对。
   * @param config 可选配置（agentRuntimeId 与 privateKeyPkcs8Base64）。
   */
  public constructor(config?: AgentIdentityConfig) {
    this.runtime = config?.agentRuntimeId ?? `attestkern-${Ed25519AgentIdentity.randomSuffix()}`;
    if (config?.privateKeyPkcs8Base64 !== undefined && config.privateKeyPkcs8Base64.length > 0) {
      this.privateKey = createPrivateKey({
        key: Buffer.from(config.privateKeyPkcs8Base64, 'base64'),
        format: 'der',
        type: 'pkcs8',
      });
    } else {
      this.privateKey = generateKeyPairSync('ed25519').privateKey;
    }
    this.publicKey = createPublicKey(this.privateKey);
  }

  /** 运行时身份 id：显式配置的 agentRuntimeId，或自动生成的 `attestkern-<随机 hex>`（跨多次运行复用）。
   * @returns 身份 id 字符串。
   */
  public runtimeId(): string {
    return this.runtime;
  }

  /** ssh-ed25519 格式公钥：取 SPKI der 末 32 字节原始公钥编码为 `ssh-ed25519 <base64>` 串。
   * @returns ssh-ed25519 编码的公钥字符串。
   */
  public publicKeySsh(): string {
    const der = this.publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
    return Ed25519AgentIdentity.encodeSshEd25519(der);
  }

  /**
   * PKCS#8 der 的 base64 私钥（**仅供生成侧一次性交付**，不进公开端口）。
   *
   * 2026-11-07 审计 P1：`AgentIdentityPort` 是运行期消费面，原先在该端口上暴露私钥导出，
   * 等于给每个拿到身份实例的工具/协议一条外带通道。现收为私有，只由
   * {@link Ed25519AgentIdentity.generateAgentKeyMaterial}（显式生成/迁移入口）调用。
   * @returns base64 编码的 PKCS#8 der 私钥。
   */
  private exportPrivateKeyPkcs8Base64(): string {
    return (this.privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer).toString('base64');
  }

  /**
   * 对原始负载做 Ed25519 签名。
   * @param payload 待签名的 UTF-8 文本。
   * @returns base64 编码的签名。
   */
  public sign(payload: string): string {
    const sig = cryptoSign(null, Buffer.from(payload, 'utf8'), this.privateKey);
    return sig.toString('base64');
  }

  /**
   * 验证原始负载的 base64 签名（fail-closed：签名非法/解码失败返回 false）。
   * @param payload 原始负载文本。
   * @param signatureB64 base64 编码的签名。
   * @returns 验签是否通过。
   */
  public verify(payload: string, signatureB64: string): boolean {
    try {
      return cryptoVerify(
        null,
        Buffer.from(payload, 'utf8'),
        this.publicKey,
        Buffer.from(signatureB64, 'base64'),
      );
    } catch {
      return false;
    }
  }

  /**
   * 签一个任务断言：对 `runtimeId:taskId:当前时间戳` 签名，连同声明打包为
   * base64url 序列化的信封（时间戳防重放）。
   * @param taskId 单次运行的任务 id。
   * @returns base64url 编码的断言信封。
   */
  public signAssertion(taskId: string): string {
    const timestamp = new Date().toISOString();
    const payload = `${this.runtime}:${taskId}:${timestamp}`;
    const signature = this.sign(payload);
    const envelope: AgentAssertionEnvelope = {
      agent_runtime_id: this.runtime,
      task_id: taskId,
      timestamp,
      signature,
    };
    return Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url');
  }

  /**
   * 验一个任务断言信封：解码并验签 + **新鲜度校验**，成功返回声明（runtime/task/时间戳）。
   *
   * 2026-11-11 审计 P2：此前只验签不查时间戳——断言签名永不过期，截获一次即可
   * 永久重放。现缺省 ±5 分钟时间窗（`maxAgeMs` 可调、`0` 显式关闭）；时间戳非法
   * 或超窗一律 null（fail-closed），与验签失败同口径。
   *
   * @param envelopeB64 base64url 编码的断言信封。
   * @param options 新鲜度选项（缺省 ±5 分钟；测试可注入 now）。
   * @returns 验签通过的声明；格式非法/字段缺失/验签失败/超窗一律返回 null（fail-closed）。
   */
  public verifyAssertion(
    envelopeB64: string,
    options?: AgentAssertionVerifyOptions,
  ): AgentIdentityClaims | null {
    try {
      const envelope = JSON.parse(
        Buffer.from(envelopeB64, 'base64url').toString('utf8'),
      ) as AgentAssertionEnvelope;
      if (
        typeof envelope.agent_runtime_id !== 'string' ||
        typeof envelope.task_id !== 'string' ||
        typeof envelope.timestamp !== 'string' ||
        typeof envelope.signature !== 'string'
      ) {
        return null;
      }
      const payload = `${envelope.agent_runtime_id}:${envelope.task_id}:${envelope.timestamp}`;
      const ok = this.verify(payload, envelope.signature);
      if (!ok) {
        return null;
      }
      const maxAgeMs = options?.maxAgeMs ?? AgentAssertionDefaultMaxAgeMs;
      if (maxAgeMs > 0) {
        const issuedAt = Date.parse(envelope.timestamp);
        if (!Number.isFinite(issuedAt)) {
          return null;
        }
        const drift = Math.abs((options?.now ?? new Date()).getTime() - issuedAt);
        if (drift > maxAgeMs) {
          return null;
        }
      }
      return {
        agentRuntimeId: envelope.agent_runtime_id,
        taskId: envelope.task_id,
        timestamp: envelope.timestamp,
      };
    } catch {
      return null;
    }
  }

  /** 形如 `AgentAssertion <envelope>` 的授权头（信封由 {@link signAssertion} 生成）。
   * @param taskId 单次运行的任务 id。
   * @returns 可直接置于 Authorization 头的完整值。
   */
  public authorizationHeader(taskId: string): string {
    return `AgentAssertion ${this.signAssertion(taskId)}`;
  }
  /**
   * 生成一段短随机 hex（用于缺省 runtime id）。
   * @returns 8 字节 CSPRNG 的 16 字符 hex 串。
   */
  private static randomSuffix(): string {
    // 2026-11-07 审计 P3：旧实现每次生成**整把 Ed25519 密钥对**、只取前 8 字节当随机数
    // （且用的是密钥材料）。身份后缀只需 8 字节随机，直接用 CSPRNG。
    return randomBytes(8).toString('hex');
  }
  /**
   * 把一段字节按 SSH 字符串格式（4 字节大端长度 + 内容）写入 blob。
   * @param blob 目标缓冲区（须预留 4 + value.length 字节空间）。
   * @param offset 写入起始偏移。
   * @param value 待写入的字节段。
   * @returns 写入后的新偏移（指向下一个可写位置）。
   */
  private static appendSshString(blob: Buffer, offset: number, value: Buffer): number {
    blob.writeUInt32BE(value.length, offset);
    value.copy(blob, offset + 4);
    return offset + 4 + value.length;
  }
  /**
   * 编码 ssh-ed25519 公钥（参考 Rust `encode_ssh_ed25519_public_key`）。
   * @param rawSpkiDer SPKI der 编码的公钥（末 32 字节为原始公钥）。
   * @returns `ssh-ed25519 <base64 blob>` 格式的公钥字符串。
   */
  private static encodeSshEd25519(rawSpkiDer: Buffer): string {
    // SPKI der 末尾 32 字节即原始公钥。
    const keyBytes = rawSpkiDer.subarray(rawSpkiDer.length - ED25519_PUBLIC_BYTES);
    const name = Buffer.from('ssh-ed25519');
    const blob = Buffer.alloc(4 + name.length + 4 + keyBytes.length);
    const o = Ed25519AgentIdentity.appendSshString(blob, 0, name);
    Ed25519AgentIdentity.appendSshString(blob, o, keyBytes);
    return `ssh-ed25519 ${blob.toString('base64')}`;
  }

  /**
   * @beta
   * 生成可持久化的密钥物料（参考 Rust `generate_agent_key_material`）。
   * @param agentRuntimeId 可选的显式身份 id；缺省自动生成。
   * @returns 含 PKCS#8 base64 私钥、ssh-ed25519 公钥与身份 id 的物料对象（私钥须安全持久化）。
   */
  public static generateAgentKeyMaterial(agentRuntimeId?: string): {
    privateKeyPkcs8Base64: string;
    publicKeySsh: string;
    agentRuntimeId: string;
  } {
    const identity = new Ed25519AgentIdentity(
      agentRuntimeId === undefined ? undefined : { agentRuntimeId },
    );
    return {
      privateKeyPkcs8Base64: identity.exportPrivateKeyPkcs8Base64(),
      publicKeySsh: identity.publicKeySsh(),
      agentRuntimeId: identity.runtimeId(),
    };
  }
}

export { KEY_DERIVATION_CONTEXT };
