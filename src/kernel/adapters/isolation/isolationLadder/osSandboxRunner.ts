import type { IsolationRequest } from '../../../../contracts/ports/runtime/isolation/isolationRequest.ts';

/**
 * 档位原生执行器（`os-sandbox` 由组合根注入；缺省 = 该档不可达）。
 *
 * 返回 `unknown` 而非泛型 `T`：执行器在**另一个执行域**里跑，它无从知道调用方的 `T`——
 * 结果由阶梯按调用方声明的 `T` 搬回（这是一处**边界断言**，与「假隔离」不同：
 * 隔离确实发生在执行器那一侧，这里只是把结果取回来）。
 */
export type OsSandboxRunner = (request: IsolationRequest<unknown>) => Promise<unknown>;
