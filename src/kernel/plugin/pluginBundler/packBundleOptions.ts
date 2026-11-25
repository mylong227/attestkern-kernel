import type { PluginProfile } from "../pluginProfileStore.ts";
import type { PluginRegistry } from "../pluginRegistry.ts";

/**
 * @beta
 * 打包参数。
 */
export interface PackBundleOptions {
  readonly workspaceDir: string;
  readonly profile: PluginProfile;
  readonly registry: PluginRegistry;
  readonly pluginsDir: string;
  /** HMAC 签名密钥文件路径（提供则对清单签名；缺省不签名）。 */
  readonly keyFile?: string | undefined;
  /**
   * Ed25519 发布者身份（G2）：提供则写入 `publisherPublicKey` + `signatureEd25519`。
   *
   * 形状取**方法形态**（`publicKeySsh()`）是为了让 `Ed25519AgentIdentity` **直接可用**：
   * 若取 `publicKeySsh: string`，每个调用点都要写 `{ publicKeySsh: id.publicKeySsh(), sign: … }`
   * 这种纯样板适配，而样板正是"接错一处就静默不签名"的温床。
   */
  readonly identity?:
    { readonly publicKeySsh: () => string; readonly sign: (payload: string) => string } | undefined;
  /** 输出目录（缺省 <workspaceDir>/.omniharness/bundles）。 */
  readonly outDir?: string | undefined;
}
