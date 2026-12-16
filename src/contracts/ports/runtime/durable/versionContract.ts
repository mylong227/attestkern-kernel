/**
 * 代码变更期的版本契约（B+ 方案 P2「version contract 写入语义」）。
 *
 * checkpoint 是「旧代码跑出来的现场」。resume 前必须判定当前代码能否解释旧现场：
 * 版本不一致且未显式声明兼容 → 拒绝 resume（fail-closed），而不是拿新代码读旧状态。
 */
export interface VersionContract {
  /** 写入 checkpoint 时的代码/协议版本标识。 */
  readonly checkpointVersion: string;
  /** 当前运行的代码/协议版本标识。 */
  readonly currentVersion: string;
  /** 宿主显式声明「current 可安全解释 checkpoint」（如仅文案变更）。 */
  readonly compatible: boolean;
}
