import type { BundleManifest } from "../pluginBundler.ts";
import type { SkillSourceObserver } from "./skillSourceObserver.ts";

/** 私有技能源选项。 */
export interface PrivateSkillSourceOptions {
  /** 源目录（团队私有源；只读枚举其中的 `*.ohb`）。 */
  readonly sourceDir: string;
  /** 信任根：允许的发布者公钥（`ssh-ed25519 …`）。**空数组 ⇒ 严格档下一切皆拒**（fail-closed）。 */
  readonly trustedPublicKeys: readonly string[];
  /**
   * 严格档：`true` ⇒ 只接收 `verified`（无签名一律拒，G2 判据）；`false` ⇒ 接收 `community` 但**如实标注**。
   */
  readonly strict: boolean;
  /** 单次扫描的包数上限（缺省 256）：源是分发渠道，无上限等于让源目录决定宿主读多少文件。 */
  readonly maxBundles?: number | undefined;
  /** 单包字节上限（缺省 64 MiB）：先 stat 再读，超限**直接拒**而不是读进来再判断。 */
  readonly maxBundleBytes?: number | undefined;
  /** 观测回调（缺省写共享 logger）。 */
  readonly observer?: SkillSourceObserver | undefined;
  /** 安装回调（组合根接既有安装路径）；拒绝的包**永不**进入这里。 */
  readonly install: (request: {
    readonly path: string;
    readonly manifest: BundleManifest;
  }) => Promise<void>;
}
