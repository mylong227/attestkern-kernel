import type { EnforcementMode } from '../security/enforcementMode.ts';

/**
 * 核心运维旋钮的**已解析快照**（端口）。
 *
 * 存在理由（架构优化阶段 1 步骤 5 / M1）：`RuntimeFlags.fromProcess()` 此前在 `Agent` /
 * `StepToolExecutor` 等核心消费者的字段初始化器里各读一次进程 env——同一回合内后构造的
 * 消费者会看到不同的旋钮值，进程 env 在运行期被改动还会暗改主循环。本端口把「启动期解析
 * 一次、冻结、注入」的结果显式化：组合根是唯一读 env 的地方（`Runtime.createRuntime`），
 * 核心只认这份注入快照，不再自行解析。
 *
 * 只包含核心消费者实际读取的语义属性；`int` 供少量按名读取的旋钮使用。
 */
export interface RuntimeFlagsPort {
  /** 长期记忆只注入可信事实。 */
  readonly trustedMemoryOnly: boolean;
  /** 会话开场注入长期记忆 primer。 */
  readonly memoryPrimerEnabled: boolean;
  /** 技能渲染预算（字符）。 */
  readonly skillBudgetChars: number;
  /** repo-map 注入（缺省开）。 */
  readonly repoMapEnabled: boolean;
  /** reviewer 阻断（缺省 advisory）。 */
  readonly reviewBlock: boolean;
  /** 上下文削减（缺省开）。 */
  readonly contextShapersEnabled: boolean;
  /** 规划强制（缺省开）。 */
  readonly planningGuardEnabled: boolean;
  /** 失控检测（缺省开）。 */
  readonly loopGuardEnabled: boolean;
  /** 硬时限（毫秒；0 = 显式关闭）。 */
  readonly loopMaxMs: number;
  /** 软时限（毫秒；0 = 显式关闭）。 */
  readonly loopSoftMs: number;
  /** 单次输出上限（未配置/非法/<=0 ⇒ undefined）。 */
  readonly maxOutputTokens: number | undefined;
  /** 回合 token 硬预算（未配置/非法/<=0 ⇒ 0）。 */
  readonly turnTokenBudget: number;
  /** 回合 token 软预算（未配置 ⇒ undefined）。 */
  readonly softTokenBudget: number | undefined;
  /** 上下文窗口覆盖（未配置/非法 ⇒ undefined）。 */
  readonly contextWindow: number | undefined;
  /** 来源追踪模式。 */
  readonly provenanceGuard: EnforcementMode;
  /** 工具暴露模式（`ATTESTKERN_TOOL_EXPOSURE`：off/monotonic/plan；缺省 plan）。 */
  readonly toolExposureMode: 'off' | 'monotonic' | 'plan';
  /**
   * 按名读取整数旋钮（非法/未配置回退默认）。
   * @param name 环境变量名。
   * @param fallback 默认值。
   * @returns 生效值。
   */
  readonly int: (name: string, fallback: number) => number;
}
