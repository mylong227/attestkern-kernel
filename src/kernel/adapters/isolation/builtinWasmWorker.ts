/**
 * wasm 执行 worker（`BuiltinWasmRunner` 的子进程侧；**J8** 的强制点在这里）。
 *
 * ## 为什么必须另起线程
 *
 * V8 的 `WebAssembly` **没有 fuel 计量**，也无法从宿主线程打断一个进入无限循环的实例
 * （`vm` 的 `timeout` 只覆盖 JS 脚本，管不到 wasm 执行）。故本档把"预算"落在**线程**上：
 * 主线程到点 `terminate()` —— 这是唯一能真正中止 wasm 的手段，也是本档称得上"隔离"的前提。
 *
 * ## 三条强制（fail-closed）
 *
 * 1. **默认拒绝全部 import**：模块只要声明了任何 import（`env.*` / WASI 等），一律拒绝执行
 *    ——"能不能触达宿主能力"不该由被隔离方声明决定；
 * 2. **超预算即被主线程终止**（本文件不负责计时；它只负责执行，超时由 {@link BuiltinWasmRunner} 处理）；
 * 3. **任何异常都回 `trap`**（含越界访问的 `RuntimeError`、编译失败、内存分配失败），
 *    并带上**可读原因**（J8 要求"拒执行且 reason 可读"）。
 *
 * ## 返回协议
 *
 * `{ kind:'ok', value }` / `{ kind:'trap', reason }` / `{ kind:'imports-denied', imports }` /
 * `{ kind:'entry-missing', entry }`。值一律转字符串（`i64` 是 bigint，结构化克隆到主线程后仍可用，
 * 但字符串更省事且不影响判据口径：本档证的是"跑没跑成"，不是"值是什么类型"）。
 */
import { parentPort, workerData } from 'node:worker_threads';
import type { WasmModuleFace } from "./builtinWasmWorker/wasmModuleFace.ts";
import type { WasmMemoryFace } from "./builtinWasmWorker/wasmMemoryFace.ts";
import type { BuiltinWasmWorkerData } from "./builtinWasmWorker/builtinWasmWorkerData.ts";
import type { WasmApi } from "./builtinWasmWorker/wasmApi.ts";

/** 取 `WebAssembly` 全局（缺失即抛——本档在无该全局的环境下不可用，属环境缺陷而非静默降级）。 */
const wasm = (globalThis as unknown as { readonly WebAssembly?: WasmApi }).WebAssembly;
void (undefined as unknown as WasmModuleFace);
export type { BuiltinWasmWorkerData } from "./builtinWasmWorker/builtinWasmWorkerData.ts";
export type { BuiltinWasmWorkerMessage } from "./builtinWasmWorker/builtinWasmWorkerMessage.ts";

import type { BuiltinWasmWorkerMessage } from "./builtinWasmWorker/builtinWasmWorkerMessage.ts";

/** wasm 执行 worker 主体。 */
export class BuiltinWasmWorker {
  /* v8 ignore next 2 */
  // 纯静态类：私有构造器，实例化路径刻意不可达。
  private constructor() {}

  /**
   * C-ABI 调用：写内存 → 调入口 → 读回 → 释放（每一步的失败都回可读 `trap`）。
   *
   * 协议（与 `crates/attestkern-wasm` 一致）：`attestkern_alloc(len) -> ptr`、
   * 入口 `(ptr, len) -> i64`（低 32 位 ptr / 高 32 位 len）、`attestkern_dealloc(ptr, len)`。
   * @param exports 模块导出
   * @param data worker 入参（含 `input`）
   * @returns worker 回传消息
   */
  private static callWithInput(
    exports: Record<string, unknown>,
    data: BuiltinWasmWorkerData,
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
      wasm === undefined ||
      !(memory instanceof wasm.Memory)
    ) {
      return {
        kind: 'trap',
        reason:
          `C-ABI 模式要求模块导出 attestkern_alloc / attestkern_dealloc / memory 与入口（默认 process）` +
          `；实际入口 ${String(entryName)}=${String(typeof entry)}`,
      };
    }
    // main() 只在 `data.input !== undefined` 时进入本方法，故 `?? ''` 的兜底不可达。
    /* v8 ignore next 1 */
    const bytes = Buffer.from(data.input ?? '', 'utf8');
    const ptr = (alloc as (len: number) => number)(bytes.length);
    const memoryFace = memory as WasmMemoryFace;
    new Uint8Array(memoryFace.buffer, ptr, bytes.length).set(bytes);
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
    const face = memoryFace as WasmMemoryFace;
    if (outPtr + outLen > face.buffer.byteLength) {
      return {
        kind: 'trap',
        reason: `返回值越界（ptr ${String(outPtr)} + len ${String(outLen)} > 内存 ${String(face.buffer.byteLength)}）`,
      };
    }
    const response = Buffer.from(new Uint8Array(memoryFace.buffer, outPtr, outLen)).toString(
      'utf8',
    );
    if (typeof dealloc === 'function') {
      (dealloc as (ptr: number, len: number) => void)(outPtr, outLen);
    }
    return { kind: 'ok', value: response };
  }

  /**
   * 执行载荷并回传结果（协议见模块注释）。
   * @returns 无返回值（结果经 `parentPort` 发出）
   */
  public static async main(): Promise<void> {
    const port = parentPort;
    if (port === null) return; // 非 worker 环境（被误 import）：静默返回，不抛。
    const data = workerData as BuiltinWasmWorkerData;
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
      const module = await wasm.compile(bytes);
      const imports = wasm.Module.imports(module).map((entry) => `${entry.module}.${entry.name}`);
      if (imports.length > 0) {
        // 默认拒绝全部 import：不提供任何宿主函数，也不假装提供。
        port.postMessage({ kind: 'imports-denied', imports } satisfies BuiltinWasmWorkerMessage);
        return;
      }
      const instance = await wasm.instantiate(module, {});
      const exports = instance.exports as Record<string, unknown>;
      // C-ABI 模式（给了入参）：走 attestkern_alloc/process/dealloc 协议，见 crates/attestkern-wasm 的 ABI 注释。
      if (data.input !== undefined) {
        port.postMessage(BuiltinWasmWorker.callWithInput(exports, data));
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
        /* v8 ignore next 1 */
        reason: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
      } satisfies BuiltinWasmWorkerMessage);
    }
  }
}

await BuiltinWasmWorker.main();
