
/**
 * @beta
 * 文件长期记忆的可选容量/预算（2026-10-29，A10）。
 */
export interface FileLongTermMemoryOptions {
  /** Atomically encrypt valid legacy plaintext facts during an explicit migration. */
  readonly migratePlaintext?: boolean | undefined;
  /** Keep facts in memory without reading or writing their file. */
  readonly persist?: boolean | undefined;
  /** 事实条数上限（默认 2000；≤0 表示不限制）。超限按「重要度低 → 更旧」淘汰并重写文件。 */
  readonly maxFacts?: number | undefined;
  /** 单次召回注入的 token 软预算（默认 4000；≤0 表示不限制，按 `字符数/4` 粗估）。 */
  readonly maxRecallTokens?: number | undefined;
  /** 是否启用自动准入/provenance（默认开；`governance:false` 或 `ATTESTKERN_MEMORY_GOVERNANCE=0` 关）。 */
  readonly governance?: boolean | undefined;
  /** 适配器级强制作用域；缺省不限制（由调用方 scopeId 参数控制）。 */
  readonly scopeId?: string | undefined;
}
