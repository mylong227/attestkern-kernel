
/** 角色规格（可被配置覆盖/扩展）。 */
export interface RoleSpec {
  /** 允许的工具模式（支持尾部 `*` 通配；`['*']` = 全部）。 */
  readonly allow: readonly string[];
  /** 拒绝的工具模式（**优先级高于** `allow`）。 */
  readonly deny?: readonly string[] | undefined;
  /** 是否允许写类工具（false ⇒ 写类一律拒，即使 `allow` 命中）。 */
  readonly mutating?: boolean | undefined;
}
