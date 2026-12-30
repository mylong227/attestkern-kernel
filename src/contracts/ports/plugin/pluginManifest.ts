/**
 * @beta
 * 插件清单（attestkern.plugin.json）。
 *
 * 吸收本实现的插件元数据思想，但字段自研、不引入第三方运行时依赖。
 * 清单声明的权限必须在 `ALL_PERMISSIONS` 白名单内，否则安装/加载阶段 fail-closed 拒绝。
 *
 * 已从 `plugin/manifest.ts` 外迁到 ports 域：原文件退化为纯再导出桶，调用点零改动。
 */
export interface PluginManifest {
  /** 唯一名（小写连字符，如 github-tools）。 */
  readonly name: string;
  /** 语义化版本。 */
  readonly version: string;
  /** 声明精确匹配的宿主发行版、插件 API 版本。旧包可以省略。 */
  readonly compatibility?: { readonly hostVersion: string; readonly apiVersion: string };
  /** 受管 plugin-store 键值数据版本；缺省表示旧包未声明。 */
  readonly dataVersion?: string;
  /** 受管存储的声明式键迁移。只在批准后的副本上执行。 */
  readonly migration?: {
    readonly from: string;
    readonly rename: Readonly<Record<string, string>>;
    readonly remove?: readonly string[];
  };
  /** 声明则必须与启动后实际登记的集合一致。 */
  readonly contributions?: { readonly tools: readonly string[]; readonly rpc: readonly string[] };
  /** 一句话描述。 */
  readonly description?: string;
  /** 作者。 */
  readonly author?: string;
  /** 主页/源码地址。 */
  readonly homepage?: string;
  /**
   * 声明权限（域.动作）。未声明=无能力。
   * 加载时经 PermissionGate 校验，超白名单即拒绝（fail-closed）。
   */
  readonly permissions?: readonly string[];
  /** 入口文件（相对插件目录），默认 index.js。 */
  readonly entry?: string;
  /**
   * 安装器将实际来源写入清单。宿主仅对有匹配代次与制品摘要的受管本地插件开放进程内装载。
   * 所有目录的裸清单与旧式清单摘要只能用于受限装载，不能自行授予宿主信任。
   */
  readonly source?: 'bundled' | 'local' | 'remote';
}
