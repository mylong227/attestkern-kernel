import type { OsSandboxRunner } from "./osSandboxRunner.ts";
import type { WasmRunner } from "./wasmRunner.ts";

/** 阶梯装配项。 */
export interface IsolationLadderOptions {
  /**
   * 允许「比资产声明更松」的档位（**默认 false**）。
   *
   * 默认关的理由：档位放宽必须有**显式**配置路径（ADR-0009 决策 6 / ADR-0010 决策 3），
   * 否则「signed 资产实际跑在进程内」这种事会被静默隐藏。
   */
  readonly allowDowngrade?: boolean | undefined;
  /** `os-sandbox` 档的原生执行器（注入即该档可达；缺省不可达）。 */
  readonly osRunner?: OsSandboxRunner | undefined;
  /**
   * `wasm` 档的执行器（注入即该档可达；缺省不可达）。
   *
   * 为什么是注入而不是内置：档位执行器属**适配器**职责（谁提供 wasm 运行时是部署决策），
   * 阶梯只负责「按档位裁决 + 不可达即拒」。零依赖实现见 `BuiltinWasmRunner`。
   */
  readonly wasmRunner?: WasmRunner | undefined;
  /** 默认超时（毫秒；缺省 5000）。 */
  readonly timeoutMs?: number | undefined;
}
