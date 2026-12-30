/**
 * 插件体系配置段（`attestkern.json` 的 `plugin` 键，M22 迁回）。
 *
 * fail-closed：`enabled !== true` 即整个切片 undefined——加载外部代码必须显式开启；
 * 权限白名单缺省 denyAll，`permissions` 显式列出才放行（值域由校验器对 ALL_PERMISSIONS 核对）。
 */
export interface PluginConfig {
  /** 显式开启插件装载（缺省关：加载外部代码是 opt-in 能力）。 */
  /** 严格要求已安装插件与候选声明当前宿主和 API 版本。 */
  readonly requireCompatibility?: boolean | undefined;
  readonly enabled?: boolean | undefined;
  /** 插件目录（缺省 `<workspaceRoot>/.attestkern/plugins`）。 */
  readonly dir?: string | undefined;
  /** 只装载这些插件名（缺省全量）。 */
  readonly only?: readonly string[] | undefined;
  /** 授予插件的权限白名单（缺省 denyAll；值必须是 `PluginPermission` 联合成员）。 */
  readonly permissions?: readonly string[] | undefined;
}
