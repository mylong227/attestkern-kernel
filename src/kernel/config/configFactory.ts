import type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
import type { ResolvedConfig } from '../../contracts/ports/config/resolvedConfig.ts';
import { ConfigSnapshotComposer } from '../composition/configSnapshotComposer.ts';
import { KernelEnv } from './kernelEnv.ts';
import { runtimeConfigInstaller } from './runtimeConfigInstaller.ts';

export type { DecisionEngineConfig } from '../../contracts/ports/config/decisionEngineConfig.ts';
export type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
export type { SelfVerifyConfig } from '../../contracts/ports/config/selfVerifyConfig.ts';
export type { SubagentPortSeed } from '../../contracts/ports/config/subagentPortSeed.ts';
export type { ResolvedConfig };

/** 从宿主配置一次解析启动快照，再交给运行端口安装器。 */
export class ConfigFactory {
  /**
   * 构造完整配置。
   * @param partial 未解析的运行配置（用户注入优先，缺省落内置实现）。
   * @returns 全部端口已填默认实现的 `ResolvedConfig`。
   */
  public static build(partial: AttestConfig): ResolvedConfig {
    const env = KernelEnv.capture();
    return KernelEnv.withSnapshot(env, () => {
      const snapshot = ConfigSnapshotComposer.compose(partial, env);
      return runtimeConfigInstaller.assemble(snapshot);
    });
  }
}

export type { ExtraTool } from '../../contracts/ports/tool/extraTool.ts';

// 成本预算（#S29）：设正数硬预算时构造单例，`BudgetedModel` 与 `budget_status` 工具共享
// （含子代同一实例）。非正数 / 未设置即关闭。
// 注（2026-09-21）：本段原为 JSDoc 却**没有任何声明跟随其后**（悬空注释）。悬空 JSDoc 会被
// **下一个**声明吸收——文档工具/编辑器会把这段说明挂到别的头上，是实打实的误挂隐患。
// 故降级为普通注释，内容一字未删。
