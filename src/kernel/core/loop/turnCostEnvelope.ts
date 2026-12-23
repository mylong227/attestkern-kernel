/**
 * 回合成本信封（M57）：**每个回合**独立记账的花费上界——与全局 `CostBudget` 正交。
 *
 * ## 为什么需要它
 *
 * 全局预算（`costBudgetUsd`）回答「这个进程总共最多花多少」；嵌入者跑多次 `runTask`
 * （批量评测 / 多会话服务）时还需要回答「**这一回合**跑飞了最多损失多少」。
 * 信封以全局预算计量的当前累计值为基线，回合内差分超限 ⇒ 该回合停止步进（事件如实
 * 留痕），全局预算与其它回合不受影响。
 *
 * ## 读数来源与纪律
 *
 * - 读数经 `BudgetDegradeSignal.spentUsd` 只读端口（core 不触碰 adapters 红线）；
 *   未配置 `costBudgetUsd` ⇒ 无读数 ⇒ 信封关闭（装配层不构造，`absent` 如实）；
 * - 信封是**硬门**（无软提醒——成本超支没有「提醒后继续烧」的合理形态）；
 * - fail-closed：读数缺失（undefined）视为不可判定 ⇒ 不拦截（与「无计量不臆造」同一
 *   口径——拦不住的闸门不能假装拦住了，花费上界由全局预算兜底）。
 */
export class TurnCostEnvelope {
  /** 回合开始时的基线（`begin()` 时刻的全局累计花费）。 */
  private baseline: number | undefined;
  /** 本回合是否已因超限停止（幂等：一旦停止不再重复记录）。 */
  private stopped = false;

  public constructor(
    private readonly signal: { readonly spentUsd?: number | undefined },
    private readonly limitUsd: number,
  ) {}

  /**
   * 记录回合起点基线（runTask 每回合调用一次）。
   * @returns 无返回值。
   */
  public begin(): void {
    this.baseline = this.signal.spentUsd;
    this.stopped = false;
  }

  /**
   * 本回合差分是否已超信封。
   * @returns 超限为 true（读数缺失/基线未建立 ⇒ false——fail-open 见类纪律 3）。
   */
  public exceeded(): boolean {
    if (this.stopped || this.baseline === undefined) {
      return false;
    }
    const spent = this.signal.spentUsd;
    if (spent === undefined) {
      return false;
    }
    return spent - this.baseline >= this.limitUsd;
  }

  /**
   * 标记本回合已因超限停止（幂等；TurnRunner 停止路径调用）。
   * @returns 无返回值。
   */
  public markStopped(): void {
    this.stopped = true;
  }

  /** 配置的信封上限（USD）。 */
  public get limit(): number {
    return this.limitUsd;
  }
}
