import type { EnforcementMode } from '../security/enforcementMode.ts';

/**
 * 能力数据流防火墙配置（M59）：`omniharness.json` / `OmniHarnessConfig.capflow` 共用。
 *
 * 语义：`mode` 缺省 off（零行为）；shadow 留证放行；enforce 拒绝命中。
 * `policyPath` 缺省使用随包 `defaults/capflow-policy.json`（external/injected →
 * mutating 默认 deny），自定义文件不合 Schema 时构造即抛（fail-closed）。
 *
 * 缺省不配置 = 不构造（零行为变更）；本段在 alpha.21 前只有编程入口。
 */
export interface CapFlowConfig {
  /** 生效模式（off = 不跑；shadow = 只记；enforce = 生效）。 */
  readonly mode?: EnforcementMode | undefined;
  /** 自定义策略文件路径（缺省随包默认策略）。 */
  readonly policyPath?: string | undefined;
}
