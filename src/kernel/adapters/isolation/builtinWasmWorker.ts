/**
 * 独立线程执行 Wasm。V8 无法按指令计费，主线程的 BuiltinWasmRunner 在超时后终止线程。
 * 编译后先检查导入，拒绝任何宿主能力。入口缺失单独报告，编译、实例化或调用失败均返回 trap。
 * 成功值以字符串回传，无返回值时为 null。
 */
import { parentPort, workerData, type MessagePort } from 'node:worker_threads';
import type { WasmModuleFace } from "./builtinWasmWorker/wasmModuleFace.ts";
import type { BuiltinWasmWorkerData } from "./builtinWasmWorker/builtinWasmWorkerData.ts";
import type { WasmApi } from "./builtinWasmWorker/wasmApi.ts";

export type { BuiltinWasmWorkerData } from "./builtinWasmWorker/builtinWasmWorkerData.ts";
export type { BuiltinWasmWorkerMessage } from "./builtinWasmWorker/builtinWasmWorkerMessage.ts";

import type { BuiltinWasmWorkerMessage } from "./builtinWasmWorker/builtinWasmWorkerMessage.ts";

/** wasm 执行 worker 主体。 */
export class BuiltinWasmWorker {
  private readonly wasm: WasmApi | undefined;

  public constructor(wasm: WasmApi | undefined) {
    this.wasm = wasm;
  }

  /**
   * C-ABI 调用：写内存 → 调入口 → 读回 → 释放（每一步的失败都回可读 `trap`）。
   *
   * 协议（与 `crates/attestkern-wasm` 一致）：`attestkern_alloc(len) -> ptr`、
   * 入口 `(ptr, len) -> i64`（低 32 位 ptr / 高 32 位 len）、`attestkern_dealloc(ptr, len)`。
   * @param exports 模块导出
   * @param data 已确认包含输入的载荷。
   * @param Memory 当前引擎的线性内存构造器。
   * @returns worker 回传消息
   */
  private callWithInput(
    exports: Record<string, unknown>,
    data: Pick<BuiltinWasmWorkerData, 'entry' | 'maxOutputBytes'> & { readonly input: string },
    Memory: WasmApi['Memory'],
  ): BuiltinWasmWorkerMessage {
    const alloc = exports['attestkern_alloc'];
    const dealloc = exports['attestkern_dealloc'];
    const entryName = data.entry ?? 'process';
    const entry = exports[entryName];
    const memory = exports['memory'];
    // `memory` 必须是 wasm 线性内存：用**最小类型面**的构造器判定（主 tsconfig 无 DOM lib，
    // 故不能写 `instanceof WebAssembly.Memory`——那会把 DOM 全局拉进整个 Node 项目）。
    if (
      typeof alloc !== 'function' ||
      typeof entry !== 'function' ||
      memory === null ||
      typeof memory !== 'object' ||
      !(memory instanceof Memory)
    ) {
      return {
        kind: 'trap',
        reason:
          `C-ABI 模式要求模块导出 attestkern_alloc / attestkern_dealloc / memory 与入口（默认 process）` +
          `；实际入口 ${String(entryName)}=${String(typeof entry)}`,
      };
    }
    const bytes = Buffer.from(data.input, 'utf8');
    const ptr = (alloc as (len: number) => number)(bytes.length);
    new Uint8Array(memory.buffer, ptr, bytes.length).set(bytes);
    const packed = (entry as (ptr: number, len: number) => bigint | number)(ptr, bytes.length);
    // i64 返回：BigInt 与本仓 worker 的 i64 语义一致；低 32 位 ptr / 高 32 位 len。
    const value = typeof packed === 'bigint' ? packed : BigInt(packed);
    const outPtr = Number(value & 0xffffffffn);
    const outLen = Number((value >> 32n) & 0xffffffffn);
    // 上限判定放在**读回之前**：模块可以返回任意 (ptr,len)，不设限等于让它决定宿主读多少字节。
    const cap = data.maxOutputBytes;
    if (cap !== undefined && outLen > cap) {
      return {
        kind: 'trap',
        reason: `返回值超限（${String(outLen)} > ${String(cap)} 字节）：模块声明的返回长度不可信，拒绝读回`,
      };
    }
    if (outPtr + outLen > memory.buffer.byteLength) {
      return {
        kind: 'trap',
        reason: `返回值越界（ptr ${String(outPtr)} + len ${String(outLen)} > 内存 ${String(memory.buffer.byteLength)}）`,
      };
    }
    const response = Buffer.from(new Uint8Array(memory.buffer, outPtr, outLen)).toString(
      'utf8',
    );
    if (typeof dealloc === 'function') {
      (dealloc as (ptr: number, len: number) => void)(outPtr, outLen);
    }
    return { kind: 'ok', value: response };
  }

  /**
   * 执行载荷并回传结果（协议见模块注释）。
   * @param port 宿主回传端口。
   * @param data 本次执行的载荷。
   * @returns 无返回值（结果经端口发出）。
   */
  public async main(
    port: Pick<MessagePort, 'postMessage'> | null,
    data: BuiltinWasmWorkerData,
  ): Promise<void> {
    if (port === null) return; // 非 worker 环境（被误 import）：静默返回，不抛。
    const wasm = this.wasm;
    try {
      if (wasm === undefined) {
        // 环境缺 `WebAssembly` 全局：如实拒绝，不静默降级（本档的全部保证都建立在它之上）。
        port.postMessage({
          kind: 'trap',
          reason: `运行环境缺 WebAssembly 全局（wasm 档不可用，不静默降级）`,
        } satisfies BuiltinWasmWorkerMessage);
        return;
      }
      const bytes = Buffer.from(data.bytesBase64, 'base64');
      const module: WasmModuleFace = await wasm.compile(bytes);
      const imports = wasm.Module.imports(module).map((entry) => `${entry.module}.${entry.name}`);
      if (imports.length > 0) {
        // 默认拒绝全部 import：不提供任何宿主函数，也不假装提供。
        port.postMessage({ kind: 'imports-denied', imports } satisfies BuiltinWasmWorkerMessage);
        return;
      }
      const instance = await wasm.instantiate(module, {});
      const { exports } = instance;
      // C-ABI 模式（给了入参）：走 attestkern_alloc/process/dealloc 协议，见 crates/attestkern-wasm 的 ABI 注释。
      const { input } = data;
      if (input !== undefined) {
        const { entry, maxOutputBytes } = data;
        port.postMessage(this.callWithInput(exports, { input, entry, maxOutputBytes }, wasm.Memory));
        return;
      }
      const entry =
        data.entry ?? Object.keys(exports).find((name) => typeof exports[name] === 'function');
      if (entry === undefined || typeof exports[entry] !== 'function') {
        port.postMessage({ kind: 'entry-missing', entry: data.entry ?? `(未找到函数导出)` });
        return;
      }
      const value = (exports[entry] as (...args: unknown[]) => unknown)();
      port.postMessage({
        kind: 'ok',
        value: value === undefined ? null : String(value),
      } satisfies BuiltinWasmWorkerMessage);
    } catch (err) {
      // 越界访问 / `unreachable` / 编译失败 / 内存不足都走这里：**如实**把原因交给上层。
      port.postMessage({
        kind: 'trap',
        // 平台边界：wasm 侧的失败恒为 Error（RuntimeError / CompileError）；
        // 非 Error 抛值只可能来自宿主注入，本 worker 不注入任何宿主函数。
        reason: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
      } satisfies BuiltinWasmWorkerMessage);
    }
  }
}

const wasm = (globalThis as unknown as { readonly WebAssembly?: WasmApi }).WebAssembly;
await new BuiltinWasmWorker(wasm).main(parentPort, workerData as BuiltinWasmWorkerData);
