import type { BundlePatch } from "./bundlePatch.ts";
import type { BundlePluginRef } from "./bundlePluginRef.ts";

/**
 * @beta
 * Bundle 清单。
 */
export interface BundleManifest {
  readonly name: string;
  readonly version: string;
  readonly plugins: readonly BundlePluginRef[];
  readonly patches: readonly BundlePatch[];
  /** HMAC-SHA256 签名（对称；旧格式与"团队内共享密钥"场景保留）。 */
  readonly signature?: string;
  /**
   * 发布者公钥（`ssh-ed25519 …`；G2 非对称签名用）。
   *
   * 为什么需要它：HMAC 是**对称**的——能验的客户端也能**伪造**。而"团队私有技能源"必须
   * 让每个成员都能验、只有发布者能签，故升级为 Ed25519：签名者持私钥，成员只持公钥（信任根）。
   */
  readonly publisherPublicKey?: string;
  /**
   * Ed25519 签名（base64；对 `canonicalManifest` 的结果签，**不含任何签名字段自身**）。
   *
   * 与 `signature`（HMAC）可共存：严格档只认这一条（见 `PrivateSkillSource`）。
   */
  readonly signatureEd25519?: string;
}
