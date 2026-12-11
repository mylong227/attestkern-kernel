
/** worker 入参（由 `builtinWasmRunner` 通过 `workerData` 传入）。 */
export interface BuiltinWasmWorkerData {
  /** 模块字节（base64；`Uint8Array` 不便于 `workerData` 往返，故编码传递）。 */
  readonly bytesBase64: string;
  /** 要调用的导出名（缺省挑第一个函数导出；C-ABI 模式下缺省 `process`）。 */
  readonly entry?: string | undefined;
  /**
   * 字符串入参（给出即走 **C-ABI 宿主协议**：`attestkern_alloc` → 写内存 → 入口(ptr,len) → 读回 → `attestkern_dealloc`）。
   */
  readonly input?: string | undefined;
  /** 返回值上限（字节；宿主下传，**读回之前**判定——先分配再检查等于已经吃掉了内存）。 */
  readonly maxOutputBytes?: number | undefined;
}
