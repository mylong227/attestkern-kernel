
/** 角色规格（可被配置覆盖/扩展）。 */
export interface RoleSpec {
  /** 允许的工具模式（支持尾部 `*` 通配；`['*']` = 全部）。 */
  readonly allow: readonly string[];
  /** 拒绝的工具模式（**优先级高于** `allow`）。 */
  readonly deny?: readonly string[] | undefined;
  /**
   * 是否允许写类工具（`true` ⇒ 放行；**省略/false ⇒ 写类一律拒**，即使 `allow` 命中）。
   *
   * 2026-12-12 CR：缺省从「可写」改为「只读」——安全开关缺字段时必须落到拒绝侧，
   * 否则 `{allow:['*']}` 这类自定义角色会静默拿到 `shell`/`write_file`。
   */
  readonly mutating?: boolean | undefined;
}
