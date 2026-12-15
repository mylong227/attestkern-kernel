/**
 * 网络出口隔离的机器可读能力自述。
 *
 * 关键边界：配置档位（mode）不是安全强度承诺。只有 real canary 通过时才能报 hard-block；
 * 只设代理环境变量、依赖客户端自愿遵守的，一律降级为 proxy-enforced / advisory。
 */
export interface NetworkIsolationCapability {
  /** 平台标识（process.platform）。 */
  readonly platform: string;
  /** 实际强度档位。 */
  readonly level: 'hard-block' | 'proxy-enforced' | 'advisory' | 'none';
  /** 判定依据（不含推测；来自平台与配置事实）。 */
  readonly basis: string;
  /** 是否有 OS 级强制阻断（与 level 一致，便于宿主断言）。 */
  readonly osEnforced: boolean;
  /** 未达 hard-block 时的已知限制，逐条可审计。 */
  readonly limitations: readonly string[];
  /** 需要真实子进程 canary 才能升级档位的提示；已通过则为空。 */
  readonly canaryHint: string;
}
