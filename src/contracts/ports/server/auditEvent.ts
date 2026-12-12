/**
 * @beta
 * 审计事件。
 *
 * ## 链字段的读取纪律（R4/p01-4，fail-closed）
 * `seq`/`prev`/`hash` 可选只是**写入侧兼容**（旧写入器没有哈希链）：类型层允许「解析成功但
 * 没有链字段的记录」，而 `detail` 又是 `unknown`——任何读取器都会默认拿到 `undefined`
 * 而不是类型错误。因此**任何读路径都必须先过链字段守卫**（`AuditChainFieldGuard`，
 * `kernel/observability`）：
 *  - 有内容却缺任意链字段 ⇒ 拒绝（机读码 `CHAIN_FIELDS_MISSING`）；
 *  - 一条链字段都没有 ⇒ 标不可校验（机读码 `CHAIN_FIELDS_ABSENT`），**不得**读成健康；
 *  - 只有 `seq`/`prev`/`hash` 三者齐全时，才允许把记录当作链上条目做语义复核。
 * 拥有审计日志写权限的角色正是哈希链要防的角色：静默丢弃链字段即可把「篡改」降级成
 * 「不可校验」，所以「不可校验」在任何健康聚合里都必须是降级态。
 */
export interface AuditEvent {
  readonly ts?: string | undefined;
  readonly type: string;
  readonly sessionId?: string | undefined;
  readonly actor?: string | undefined;
  readonly detail?: unknown | undefined;
  /** 链序号（从 1 开始递增）。仅哈希链写入后才有值；读取侧缺此字段即按上一条纪律处理。 */
  readonly seq?: number | undefined;
  /** 上一条记录哈希（首条为创世前驱）。 */
  readonly prev?: string | undefined;
  /** 本条哈希 = SHA256(prev ‖ canonical(本条))。 */
  readonly hash?: string | undefined;
}
