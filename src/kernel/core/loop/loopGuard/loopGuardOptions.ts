
export interface LoopGuardOptions {
  /** 同调用（名+规范化参数）连续重复上限，默认 3。0 = 关闭。 */
  readonly maxExactRepeats?: number;
  /** 循环窗口长度（最近 N 个工具调用内找周期），默认 8。0 = 关闭。 */
  readonly cycleWindow?: number;
  /** 最大循环周期长度，默认 4（A→B→A→B 周期 2；A→B→C→A 周期 3）。 */
  readonly maxCyclePeriod?: number;
  /** 会话 wall-clock 上限（ms），默认 0 = 关闭。到点直接熔断。 */
  readonly maxDurationMs?: number;
  /**
   * 软时限（ms）：到点只注入「开始收尾」nudge，**不熔断**；配合 `maxDurationMs` 形成
   * 「先劝收尾，再硬停」的两段式。默认 0 = 关闭（由 `Agent` 按 env 装配 30 分钟）。
   */
  readonly softDeadlineMs?: number;
  /** 同一检测连续触发多少次升级为 abort，默认 2。 */
  readonly nudgeLimit?: number;
  /**
   * 同一「工具 + 结果指纹」在窗口内出现多少次判为冗余取回，默认 4；0 = 关闭。
   *
   * 为什么不是 2：读同一文件两次是合法复查（例如改完后确认），3 次已偏多，4 次基本可判定
   * 模型在**重复获取同一份信息**而没有推进。首次只 nudge（不杀），连续触发才 abort。
   */
  readonly maxRedundantResults?: number;
  /**
   * 同一调用（名 + 规范化参数）连续失败多少次触发断路 nudge，默认 2；0 = 关闭（R33）。
   *
   * 为什么是 2：失败重试一次是合法行为（瞬时竞态/权限刚补），第二次原样重试已经说明
   * 模型没有消化失败信息——此时注入「先看现状再改道」的指令收益最大。
   */
  readonly failureStreakLimit?: number;
  /** 结果指纹窗口长度（最近 N 个成功结果），默认 64。 */
  readonly resultWindow?: number;
  /** 文件维度失控检测（振荡/抖动）开关，默认开。
   *
   * 存在理由（2026-10-01 审计）：`ATTESTKERN_LOOPGUARD=0` 只关了 `maxExactRepeats` 与
   * `cycleWindow`，edit 维度检测无门控照跑 —— 文档承诺「关闭失控检测」而实际
   * `edit-oscillation` / `edit-thrash` 连续 2 次仍会熔断，批量 codemod 场景被误杀且
   * 用户找不到关闭开关。设为 false 才是真正的全量关闭。
   */
  readonly editChecks?: boolean;
}
