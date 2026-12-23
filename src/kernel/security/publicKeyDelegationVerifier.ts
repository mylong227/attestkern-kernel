import { Ed25519PublicKey } from '../../foundation/ed25519PublicKey.ts';
import type { DelegationVerifierPort } from '../../contracts/ports/runtime/delegation/delegationVerifierPort.ts';

/**
 * 仅公钥的委托验签身份（用于信任根快照加载；无私钥）。
 *
 * 签名编码与 `AgentIdentityPort.verify` 一致：base64。
 */
export class PublicKeyDelegationVerifier implements DelegationVerifierPort {
  /**
   * @param kid 签发者 id。
   * @param keyMaterial SSH/PEM/SPKI 公钥。
   */
  public constructor(
    private readonly kid: string,
    private readonly keyMaterial: string,
  ) {}

  /** @returns 签发者 id。 */
  public runtimeId(): string {
    return this.kid;
  }

  /**
   * 验签。
   * @param payload 被签名正文。
   * @param signature base64 签名。
   * @returns 是否通过（fail-closed）。
   */
  public verify(payload: string, signature: string): boolean {
    return Ed25519PublicKey.verifyMaterial(payload, signature, this.keyMaterial, 'base64');
  }

  /** @returns 原始公钥材料。 */
  public publicKeySsh(): string {
    return this.keyMaterial;
  }
}
