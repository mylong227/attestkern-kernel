/**
 * 区分性检索对照池（M97）的类型声明——TS 测试（池纯度自检判据）消费 .mjs fixture 的
 * 唯一声明面（零逻辑，形状与实现同源）。
 */
export declare class DiscriminatingPool {
  private constructor();

  /**
   * 构造三级池（每级 count 条）。
   * @param count 每级条数（1–10，池标定域）。
   * @returns 三级池（easy / medium / hard）。
   */
  public static build(count?: number): readonly { readonly tier: string; readonly cases: readonly { readonly id: string; readonly question: string; readonly answer: string; readonly facts: readonly { readonly text: string }[] }[] }[];

  /**
   * 池纯度自检（review-r13 P1-2/P2-1/P2-2 的机检背书）。
   * @param count 每级条数。
   * @returns 违规明细（空数组 = 纯度成立）。
   */
  public static selfCheck(count?: number): readonly string[];

  /**
   * 邻居实体 id 生成：候选撞目标 id 时 +1 避让。
   * @param candidate 候选 id。
   * @param target 目标实体 id。
   * @param modulus id 取值域。
   * @returns 不等于 target 的邻居 id。
   */
  public static siblingIdOf(candidate: number, target: number, modulus: number): number;
}
