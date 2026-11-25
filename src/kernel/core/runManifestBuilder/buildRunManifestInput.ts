
/** 构建输入。 */
export interface BuildRunManifestInput {
  /** 工作区根。 */
  readonly workspace: string;
  /** 模型名。 */
  readonly model: string;
  /** 推理强度（可选）。 */
  readonly reasoning?: string | undefined;
  /** 是否只读计划模式。 */
  readonly planMode: boolean;
  /** 工具暴露规划模式（`off` / `plan`）。 */
  readonly exposureMode: 'off' | 'plan' | 'monotonic';
  /** 本回合可见工具名（调用方传入未排序清单即可）。 */
  readonly tools: readonly string[];
  /** 用户提示原文（只哈希，不存）。 */
  readonly prompt: string;
  /** 会话开始时生效的策略快照哈希（可选；旧调用零变更）。 */
  readonly policySnapshotHash?: string | undefined;
  /** 清单时间（测试注入受控时钟）。 */
  readonly now?: Date | undefined;
}
