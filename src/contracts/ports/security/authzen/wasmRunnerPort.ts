import type { IsolationRequest } from '../../runtime/isolation/isolationRequest.ts';
import type { IsolationResult } from '../../runtime/isolation/isolationResult.ts';

/**
 * Wasm 策略执行端口的**最小面**（只要 `run`）。
 *
 * 不绑定整个 `IsolationPort`（它还要 `available`），便于注入假执行器做可证伪测试，
 * 同时保证真实档位（{@link BuiltinWasmRunner}）能直接满足。
 */
export interface WasmRunnerPort {
  run<T>(request: IsolationRequest<T>): Promise<IsolationResult<T>>;
}
