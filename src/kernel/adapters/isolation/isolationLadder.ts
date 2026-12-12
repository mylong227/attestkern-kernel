/**
 * 信任-隔离阶梯实现（Wave C · ADR-0010）：`IsolationPort` 的落地。
 *
 * ## 每一档的**真实**行为与边界（不吹牛版）
 *
 * | 档位              | 状态        | 做什么                                                                                     |
 * | ----------------- | ----------- | ------------------------------------------------------------------------------------------ |
 * | `in-process`      | ✅ 可用     | 直接调用（**逐位等价**：同一闭包在档内跑出的结果与直接调用完全一致）                        |
 * | `vm`              | ✅ best-effort | 独立 Worker 里的 `node:vm` 受限上下文 + V8 vm timeout；宿主级未处理 rejection / 动态 import 崩溃只终止执行线程 |
 * | `os-sandbox`      | ⚠️ 需注入   | 由组合根注入档位原生执行器（`osRunner`）；未注入 ⇒ `level-unavailable`（不假装有 OS 沙箱） |
 * | `wasm`            | ⚠️ 需注入   | 注入 `wasmRunner`（本仓内置实现 `BuiltinWasmRunner`，零新依赖）⇒ 可达；未注入 ⇒ `level-unavailable` |
 *
 * **诚实标注（沿 ADR-0006 与 `plugin/sandbox.ts` 的既有表述）**：`node:vm` **不是**安全边界，
 * 只是「让普通资产代码够不到宿主」的 best-effort 约束；Worker 解决的是**可用性**（未处理
 * rejection / 动态 import 崩溃不再穿透内核进程），不是跨 realm 逃逸。真要挡对抗性代码，
 * 得用 `os-sandbox` 或 `wasm`。
 *
 * @maturity L1 — 四档行为与三条 fail-closed（不可达拒 / 只可收紧 / 逃逸即拒）判据钉死
 * @maturityEvidence tests/unit/isolationLadder.test.ts
 */
import { Worker } from 'node:worker_threads';
import type { IsolationLevel } from '../../../contracts/ports/capability.ts';
import { ISOLATION_LEVEL_ORDER } from '../../../contracts/ports/capability.ts';
import type { IsolationDenial } from '../../../contracts/ports/runtime/isolation/isolationDenial.ts';
import type { IsolationPort } from '../../../contracts/ports/runtime/isolation/isolationPort.ts';
import type { IsolationRequest } from '../../../contracts/ports/runtime/isolation/isolationRequest.ts';
import type { IsolationResult } from '../../../contracts/ports/runtime/isolation/isolationResult.ts';
import { ErrorMessage } from '../../util/errorMessage.ts';
import { WorkerEntryUrl } from '../../util/concurrency/workerEntryUrl.ts';
import type { IsolationVmWorkerData } from './isolationVmWorker/isolationVmWorkerData.ts';
import type { IsolationVmWorkerMessage } from './isolationVmWorker/isolationVmWorkerMessage.ts';
import type { OsSandboxRunner } from "./isolationLadder/osSandboxRunner.ts";

/** 默认 vm 超时（同步段；与插件沙箱同量级）。 */
const DEFAULT_TIMEOUT_MS = 5_000;
/** Worker 启动 + 消息往返的额外宽限（主线程硬终止只在 Worker 完全失联时触发）。 */
const VM_WORKER_STARTUP_GRACE_MS = 2_000;
/** vm Worker 的堆上限：载荷 OOM 只终止执行线程，不拖垮内核。 */
const VM_WORKER_MAX_HEAP_MB = 256;
export type { IsolationLadderOptions } from "./isolationLadder/isolationLadderOptions.ts";
export type { OsSandboxRunner } from "./isolationLadder/osSandboxRunner.ts";
export type { WasmRunner } from "./isolationLadder/wasmRunner.ts";

import type { WasmRunner } from "./isolationLadder/wasmRunner.ts";

import type { IsolationLadderOptions } from "./isolationLadder/isolationLadderOptions.ts";

/** 信任-隔离阶梯：按档位执行载荷，不可达即拒（绝不降档）。 */
export class IsolationLadder implements IsolationPort {
  /** 是否允许显式放宽档位。 */
  private readonly allowDowngrade: boolean;
  /** OS 沙箱档的原生执行器。 */
  private readonly osRunner?: OsSandboxRunner | undefined;
  /** wasm 档的执行器（缺省不可达）。 */
  private readonly wasmRunner?: WasmRunner | undefined;
  /** 默认超时。 */
  private readonly timeoutMs: number;

  /**
   * @param opts 放宽开关 / OS 沙箱执行器 / 默认超时
   */
  public constructor(opts: IsolationLadderOptions = {}) {
    this.allowDowngrade = opts.allowDowngrade === true;
    this.osRunner = opts.osRunner;
    this.wasmRunner = opts.wasmRunner;
    this.timeoutMs = Math.max(1, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  }

  /**
   * 某档位是否可达（供组合根与 CLI 如实申报能力边界）。
   * @param level 档位
   * @returns 可达为 true
   */
  public available(level: IsolationLevel): boolean {
    if (level === 'in-process' || level === 'vm') return true;
    if (level === 'os-sandbox') return this.osRunner !== undefined;
    if (level === 'wasm') return this.wasmRunner !== undefined;
    return false;
  }

  /**
   * 在（至多请求档位的）隔离内执行载荷。
   * @param request 请求（资产 + 载荷 + 可选档位/超时）
   * @returns 执行结果或拒因
   */
  public async run<T>(request: IsolationRequest<T>): Promise<IsolationResult<T>> {
    const declared = request.asset.governance.isolation;
    const requested = request.level ?? declared;
    const denial = this.admit(requested, declared, request.payload.kind);
    if (denial !== undefined) return { ok: false, denied: denial };
    return this.execute(requested, request);
  }

  /**
   * 准入判定（三条 fail-closed 中的两条：只可收紧 + 档位/载荷可达性）。
   * @param requested 请求档位
   * @param declared 资产声明档位
   * @param payloadKind 载荷类型
   * @returns 拒因；放行时 undefined
   */
  private admit(
    requested: IsolationLevel,
    declared: IsolationLevel,
    payloadKind: 'closure' | 'js-source' | 'wasm-module',
  ): IsolationDenial | undefined {
    // ① 只可收紧：请求比声明更松 ⇒ 默认拒（放宽需组合根显式 allowDowngrade）。
    if (
      !this.allowDowngrade &&
      ISOLATION_LEVEL_ORDER.indexOf(requested) < ISOLATION_LEVEL_ORDER.indexOf(declared)
    ) {
      return {
        code: 'downgrade-not-allowed',
        level: requested,
        reason: `档位放松被拒：资产声明 ${String(declared)}，请求 ${String(requested)}（放宽需显式配置 allowDowngrade）`,
      };
    }
    // ② 档位可达性：不可达即拒，**不降档**。
    if (!this.available(requested)) {
      return {
        code: 'level-unavailable',
        level: requested,
        reason:
          requested === 'wasm'
            ? `wasm 档不可达：未注入 wasm 执行器（本仓内置实现见 BuiltinWasmRunner），拒绝执行而不静默降档`
            : `${String(requested)} 档不可达：未注入该档的原生执行器，拒绝执行而不静默降档`,
      };
    }
    // ③ 载荷与档位匹配：宿主闭包无法跨 realm，在更严档位上执行只会得到「假隔离」。
    if (payloadKind === 'closure' && requested !== 'in-process') {
      return {
        code: 'payload-unsupported',
        level: requested,
        reason: `宿主闭包无法搬进 ${String(requested)} 档（跨 realm 会得到假隔离）；请改用该档原生载荷`,
      };
    }
    if (payloadKind === 'wasm-module' && requested !== 'wasm') {
      return {
        code: 'payload-unsupported',
        level: requested,
        reason: `wasm 载荷需要 wasm 档，当前档位 ${String(requested)} 不支持`,
      };
    }
    return undefined;
  }

  /**
   * 分派到档位执行。
   * @param level 生效档位
   * @param request 请求
   * @returns 执行结果
   */
  private async execute<T>(
    level: IsolationLevel,
    request: IsolationRequest<T>,
  ): Promise<IsolationResult<T>> {
    if (level === 'in-process') return this.runInProcess(request.payload as never);
    if (level === 'vm') return this.runInVm(request);
    if (level === 'os-sandbox') return this.runInOsSandbox(level, request);
    if (level === 'wasm') return this.runInWasm(level, request);
    return {
      ok: false,
      denied: {
        code: 'level-unavailable',
        level,
        reason: `档位 ${String(level)} 不可达：拒绝执行（不静默降档）`,
      },
    };
  }

  /**
   * `in-process` 档：直接调用（**逐位等价**是这一档的全部承诺）。
   *
   * 载荷抛错 ⇒ 归 `trap` 拒因（**绝不把异常透出去**：`run` 的契约是「要么结果、要么拒因」，
   * 让异常逃逸会让调用方（如装包冒烟）在多资产循环里半途中止，留下不一致状态）。
   * @param payload 载荷（闭包）
   * @returns 执行结果
   */
  private async runInProcess<T>(payload: {
    readonly kind: 'closure';
    readonly run: () => T | Promise<T>;
  }): Promise<IsolationResult<T>> {
    try {
      return { ok: true, value: await payload.run(), level: 'in-process' };
    } catch (err) {
      return {
        ok: false,
        denied: {
          code: 'trap',
          level: 'in-process',
          reason: `in-process 档载荷抛错：${String(ErrorMessage.of(err))}`,
        },
      };
    }
  }

  /**
   * `vm` 档：在独立 Worker 线程里跑受限上下文 + V8 vm timeout。
   *
   * 为什么不留在主线程（2026-12-12 CR P1）：载荷可以在 `runInContext` 返回**之后**
   * 丢弃一个 rejected Promise，或用构造器链构造动态 import；两者都会变成宿主级
   * `unhandledRejection` / `uncaughtException`，主线程的 `try/catch` 接不住。Worker
   * 把这类崩溃限制在执行线程内，主线程只收「成功值 / 拒因」。
   * @param request 请求（载荷须为 `js-source`）
   * @returns 执行结果
   */
  private async runInVm<T>(request: IsolationRequest<T>): Promise<IsolationResult<T>> {
    const payload = request.payload;
    if (payload.kind !== 'js-source') {
      return {
        ok: false,
        denied: {
          code: 'payload-unsupported',
          level: 'vm',
          reason: `vm 档只接受 js-source 载荷（当前 ${String(payload.kind)}）`,
        },
      };
    }
    const timeoutMs = IsolationLadder.effectiveTimeoutMs(request.timeoutMs ?? this.timeoutMs);
    const worker = new Worker(WorkerEntryUrl.resolve(import.meta.url, 'isolationVmWorker'), {
      workerData: {
        code: payload.code,
        filename: payload.filename ?? 'isolation-vm',
        timeoutMs,
      } satisfies IsolationVmWorkerData,
      resourceLimits: { maxOldGenerationSizeMb: VM_WORKER_MAX_HEAP_MB },
    });
    return await new Promise<IsolationResult<T>>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (result: IsolationResult<T>): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        void worker.terminate();
        resolve(result);
      };
      timer = setTimeout(() => {
        finish({
          ok: false,
          denied: {
            code: 'timeout',
            level: 'vm',
            reason: `vm 档执行超时：Worker 未在 ${String(timeoutMs + VM_WORKER_STARTUP_GRACE_MS)}ms 内回传结果，已强制终止`,
          },
        });
      }, timeoutMs + VM_WORKER_STARTUP_GRACE_MS);
      worker.on('message', (message: IsolationVmWorkerMessage) => {
        if (message.kind === 'ok') {
          finish({ ok: true, value: message.value as T, level: 'vm' });
          return;
        }
        if (message.kind === 'denied') {
          finish({
            ok: false,
            denied: { code: message.code, level: 'vm', reason: message.reason },
          });
          return;
        }
        finish({ ok: false, denied: IsolationLadder.denialOfVmError(new Error(message.reason)) });
      });
      worker.on('error', (error: Error) => {
        finish({
          ok: false,
          denied: {
            code: 'trap',
            level: 'vm',
            reason: `vm 执行线程异常：${String(ErrorMessage.of(error))}`,
          },
        });
      });
      worker.on('exit', (code: number) => {
        if (!settled) {
          finish({
            ok: false,
            denied: {
              code: 'trap',
              level: 'vm',
              reason: `vm 执行线程未回传结果即退出（exit ${String(code)}）`,
            },
          });
        }
      });
    });
  }

  /**
   * `wasm` 档：交给注入的执行器（本类不假装自己有 wasm 运行时）。
   *
   * 与 os 档的关键差别：执行器**自己产出完整结论**（越界 / 超预算 / import 拒绝都是档位内判定），
   * 故这里只做"缺件即拒"与"异常兜底"，不替它解释失败原因——替它解释就会掩盖真实拒因。
   * @param level 生效档位
   * @param request 请求
   * @returns 执行结果
   */
  private async runInWasm<T>(
    level: IsolationLevel,
    request: IsolationRequest<T>,
  ): Promise<IsolationResult<T>> {
    if (this.wasmRunner === undefined) {
      return {
        ok: false,
        denied: {
          code: 'level-unavailable',
          level,
          reason:
            `wasm 档不可达：未注入 wasm 执行器（零依赖实现见 BuiltinWasmRunner），拒绝执行而不静默降档`,
        },
      };
    }
    try {
      return await this.wasmRunner(request);
    } catch (err) {
      return {
        ok: false,
        denied: {
          code: 'trap',
          level,
          reason: `wasm 执行器异常：${String(ErrorMessage.of(err))}`,
        },
      };
    }
  }

  /**
   * `os-sandbox` 档：交给组合根注入的原生执行器（本类不假装自己有 OS 沙箱）。
   * @param level 生效档位
   * @param request 请求
   * @returns 执行结果
   */
  private async runInOsSandbox<T>(
    level: IsolationLevel,
    request: IsolationRequest<T>,
  ): Promise<IsolationResult<T>> {
    if (this.osRunner === undefined) {
      return {
        ok: false,
        denied: {
          code: 'level-unavailable',
          level,
          reason: `os-sandbox 档不可达：未注入原生执行器，拒绝执行而不静默降档`,
        },
      };
    }
    try {
      const value = await this.osRunner(request as IsolationRequest<unknown>);
      return { ok: true, value: value as T, level };
    } catch (err) {
      return {
        ok: false,
        denied: {
          code: 'trap',
          level,
          reason: `os-sandbox 执行被拒：${String(ErrorMessage.of(err))}`,
        },
      };
    }
  }

  /**
   * 生效超时：非法值（非有限 / 非正）回落默认，绝不把 NaN 透给 Worker。
   * @param requested 请求或构造器给出的毫秒数
   * @returns 生效毫秒数
   */
  private static effectiveTimeoutMs(requested: number): number {
    if (!Number.isFinite(requested) || requested <= 0) return DEFAULT_TIMEOUT_MS;
    return Math.max(1, Math.floor(requested));
  }

  /**
   * 判 vm 异常的性质：超时 / 逃逸（触达宿主能力）/ trap。
   * @param err 异常
   * @returns 拒因
   */
  private static denialOfVmError(err: unknown): IsolationDenial {
    const message = ErrorMessage.of(err);
    if (/timed out|timeout/i.test(message)) {
      return {
        code: 'timeout',
        level: 'vm',
        reason: `vm 档执行超时（同步段被 V8 中止）：${String(message)}`,
      };
    }
    if (
      /require\s+is\s+not\s+defined|process\s+is\s+not\s+defined|Cannot find module/i.test(message)
    ) {
      return { code: 'escape', level: 'vm', reason: `vm 档执行试图触达宿主能力：${String(message)}` };
    }
    // R5/p22-2：`eval` / `Function` 被遮蔽（见 Worker 侧）——载荷试图用它们凭空造代码时归为逃逸，
    // 而不是含糊的 trap（归因可查：这不是载荷语法错误，是被挡下的代码构造尝试）。
    if (/eval is not a function|Function is not a function/i.test(message)) {
      return {
        code: 'escape',
        level: 'vm',
        reason: `vm 档禁止 eval/Function 动态构造代码（全局已遮蔽）：${String(message)}`,
      };
    }
    // 构造器链绕过了文本闸门与遮蔽，动态 import 在宿主 realm 抛出的机读错误；
    // Worker 已把崩溃限制在执行线程内，这里归为「载荷不支持」而不是含糊的 trap。
    if (/ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING|动态 import|dynamic import/i.test(message)) {
      return {
        code: 'payload-unsupported',
        level: 'vm',
        reason: `vm 档禁止动态 import（没有可用的模块回调，且会以未处理 rejection 崩宿主）：${String(message)}`,
      };
    }
    return { code: 'trap', level: 'vm', reason: `vm 档执行异常：${String(message)}` };
  }
}
