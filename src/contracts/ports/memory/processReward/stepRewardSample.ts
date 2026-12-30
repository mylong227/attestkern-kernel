
/**
 * 步骤级过程奖励端口（P3 · process reward 监督层）。
 *
 * 口径必须诚实：这不是训练好的生成式 PRM，而是把每一次「写源码 → 跑真实测试」的
 * 步骤结果（可选 `noul` 预判）沉淀为可校准的监督样本，并提供基于历史通过率的先验。
 * 它当前只用于离线校准/影子排序，**不**直接决定工具是否执行。
 */

/** 一条步骤级奖励样本。 */
export interface StepRewardSample {
  /** 会话 id（可选；数据集切分时用于**按会话**隔离，避免泄漏）。 */
  readonly sessionId?: string | undefined;
  /** 工具名。 */
  readonly toolName: string;
  /** 本次改动目标（工作区相对路径）。 */
  readonly targets: readonly string[];
  /** Laya `noul` 预判（不可用/未接时为 undefined）。 */
  readonly noul?: number | undefined;
  /** 真实测试是否通过。 */
  readonly passed: boolean;
  /** 旧样本未分级。命令成功不能解释为目标文件验证通过。 */
  readonly scope?: 'verified-paths' | 'command';
  /** 退出码（超时/未跑时为 null）。 */
  readonly exitCode: number | null;
  /** 记录时间（ISO）。 */
  readonly at: string;
}
