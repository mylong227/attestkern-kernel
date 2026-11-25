
/**
 * 运维限制的**结构定义**（段 → 键 → 合法区间 + 数据文件的记录字段）。
 *
 * ## 为什么从 `runtimeLimits.ts` 拆出来
 *
 * 2026-10-30 P9 之后 `RuntimeLimits` 类所在文件逼近「上帝类」门禁（codeLines > 500）。
 * 区间表本身是**数据**（不是解析逻辑），拆出来后类文件只留解析与校验行为；
 * 区间改动仍只改这一处（`runtimeLimits.ts` 与 `limitsConfigValidator.ts` 都从这里取）。
 *
 * ## 为什么区间留在代码而不是 `defaults/limits.json`
 *
 * 区间是**校验策略**（比如"保留数不得为 0"这种脚枪闸），不是随部署变化的出厂值；
 * 出厂值与环境变量名在数据文件里。
 */

/** 单段各键的合法区间（闭区间，整数）。 */
export interface LimitBound {
  readonly min: number;
  readonly max: number;
}
