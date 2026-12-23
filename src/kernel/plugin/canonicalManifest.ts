import { Canonical } from '../../foundation/canonical.ts';

/**
 * 清单规范化（2026-10-21 从 `PluginBundler` 拆出，供 bundle 与插件安装验签共用）。
 *
 * 为什么独立：`PluginSignature` 需要同一份「稳定键序、剔除签名字段」口径，但直接 import
 * `PluginBundler` 会形成 `pluginRegistry → pluginSignature → pluginBundler → pluginRegistry`
 * 的依赖环（架构门禁会拦）。把纯函数下沉到这里，两个消费方都只依赖它。
 *
 * 2026-11-07 审计 P2：本类原有的递归稳定序列化是第 N 份手写实现，已收敛到
 * {@link Canonical.stableStringify}（键排序/数组保序/undefined 省略的语义逐字一致；
 * 插件签名判据钉住字节不变）。
 */
export class CanonicalManifest {
  /**
   * 规范化清单：剔除 `signature` / `signatureEd25519`，其余字段按**每一层**键排序序列化。
   *
   * @param value 清单对象（bundle 或插件 manifest）。
   * @returns 稳定键序的规范化 JSON（不含任何签名字段）。
   */
  public static of(value: Record<string, unknown>): string {
    const { signature: _omit, signatureEd25519: _omitEd, ...rest } = value;
    return Canonical.stableStringify(rest);
  }
}
