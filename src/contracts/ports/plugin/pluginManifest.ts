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
   * **安全相关**：装载器据此选择隔离档（`bundled`/`local` ⇒ 宿主进程内 import；
   * `remote`/缺失 ⇒ Worker + OS 沙箱）。
   *
   * **磁盘上的值不可信**（R4/p02-2）：清单在 `<workspaceRoot>/.attestkern/plugins` 里、
   * 工作区内可写，模型一次 `write_file` 就能把 `remote` 翻成 `local`。因此缺省的默认目录
   * 必须由宿主侧安装记录（`<AttestHome>/plugin-trust.json`：安装来源 + 清单摘要）背书才
   * 按 `bundled`/`local` 处理；记录缺失/损坏/摘要不符一律降级为不可信（Worker）。
   * 只有运维显式指定的自定义 `plugin.dir`（非默认工作区路径）才认可自述值。
   */
  readonly source?: 'bundled' | 'local' | 'remote';
}
