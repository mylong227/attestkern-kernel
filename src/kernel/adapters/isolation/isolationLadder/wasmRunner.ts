import type { IsolationRequest } from '../../../../contracts/ports/runtime/isolation/isolationRequest.ts';
import type { IsolationResult } from '../../../../contracts/ports/runtime/isolation/isolationResult.ts';

/**
 * `wasm` 档执行器签名（注入即该档可达；零依赖实现见 `BuiltinWasmRunner`）。
 *
 * 与 `OsSandboxRunner` 的差别：os 执行器只需"把载荷跑起来"，而 wasm 档**必须自己产出完整的
 * `IsolationResult`**——越界/fuel 超限/import 拒绝都是**档位内部**的判定，阶梯不替它猜。
 */
export type WasmRunner = <T>(request: IsolationRequest<T>) => Promise<IsolationResult<T>>;
