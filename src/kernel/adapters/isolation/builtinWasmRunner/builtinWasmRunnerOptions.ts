
/** wasm 执行器选项。 */
export interface BuiltinWasmRunnerOptions {
  /** 缺省超时（毫秒；缺省 2000）。**这是本档真正生效的预算形式**（见模块注释的差别说明）。 */
  readonly timeoutMs?: number | undefined;
  /** worker 堆上限（MiB；缺省 64）。 */
  readonly maxHeapMb?: number | undefined;
  /** 模块字节上限（缺省 16 MiB）。 */
  readonly maxModuleBytes?: number | undefined;
  /** C-ABI 入参上限（缺省 1 MiB）。 */
  readonly maxInputBytes?: number | undefined;
  /** 返回值上限（缺省 8 MiB）。 */
  readonly maxOutputBytes?: number | undefined;
  /**
   * 模块**线性内存**上限（MiB；缺省 256）。
   *
   * 与 `maxHeapMb` 的区别很重要：后者只约束 **V8 堆**，而 **wasm 线性内存不占 V8 堆**
   * ——只设堆上限挡不住"声明 4 GiB 内存"的模块。故这里在**实例化之前**读模块的 memory 段
   * （`WasmMemoryLimits`）：**未声明上限**（可无限 grow）或超出本值 ⇒ 直接拒执行。
   */
  readonly maxMemoryMb?: number | undefined;
}
