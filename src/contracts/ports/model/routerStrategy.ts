/** 路由策略（`ucb1` = 自适应多臂老虎机：按成功/延迟学习）。 */
export type RouterStrategy =
  'least-cost' | 'round-robin' | 'by-task' | 'by-context' | 'by-role' | 'health-fallback' | 'ucb1';

/**
 * 路由策略的**运行时清单**（M118 单源收敛：与类型联合逐值一致——类型管编译期、
 * 清单管运行期校验，二者由 `tests/unit/configSelfHeal.test.ts` 双向机械核对防漂移）。
 * 此前 `configBuilder.buildRouter` 内联手写第二份 Set（审计 P2-2「同类逻辑第二份」信号）。
 */
export const ROUTER_STRATEGIES: readonly RouterStrategy[] = [
  'least-cost',
  'round-robin',
  'by-task',
  'by-context',
  'by-role',
  'health-fallback',
  'ucb1',
];
