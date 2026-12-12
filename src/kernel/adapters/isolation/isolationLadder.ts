/**
 * 信任-隔离阶梯实现（Wave C · ADR-0010）：`IsolationPort` 的落地。
 *
 * ## 每一档的**真实**行为与边界（不吹牛版）
 *
 * | 档位              | 状态        | 做什么                                                                                     |
 * | ----------------- | ----------- | ------------------------------------------------------------------------------------------ |
 * | `in-process`      | ✅ 可用     | 直接调用（**逐位等价**：同一闭包在档内跑出的结果与直接调用完全一致）                        |
 * | `vm`              | ✅ best-effort | `node:vm` 受限上下文 + **V8 vm timeout**（能真正打断同步死循环）；禁 `require`/`process`/… |
 * | `os-sandbox`      | ⚠️ 需注入   | 由组合根注入档位原生执行器（`osRunner`）；未注入 ⇒ `level-unavailable`（不假装有 OS 沙箱） |
 * | `wasm`            | ⚠️ 需注入   | 注入 `wasmRunner`（本仓内置实现 `BuiltinWasmRunner`，零新依赖）⇒ 可达；未注入 ⇒ `level-unavailable` |
 *
 * **诚实标注（沿 ADR-0006 与 `plugin/sandbox.ts` 的既有表述）**：`node:vm` **不是**安全边界，
 * 只是「让普通资产代码够不到宿主」的 best-effort 约束；跨过首个 `await` 之后的同步死循环
 * 无法就地中止（V8 的终止只覆盖 `runInContext` 期间）。真要挡对抗性代码，得用 wasm 或独立进程。
 *
 * @maturity L1 — 四档行为与三条 fail-closed（不可达拒 / 只可收紧 / 逃逸即拒）判据钉死
 * @maturityEvidence tests/unit/isolationLadder.test.ts
 */
import { Script, createContext } from 'node:vm';
import type { IsolationLevel } from '../../../contracts/ports/capability.ts';
import { ISOLATION_LEVEL_ORDER } from '../../../contracts/ports/capability.ts';
import type { IsolationDenial } from '../../../contracts/ports/runtime/isolation/isolationDenial.ts';
import type { IsolationPort } from '../../../contracts/ports/runtime/isolation/isolationPort.ts';
import type { IsolationRequest } from '../../../contracts/ports/runtime/isolation/isolationRequest.ts';
import type { IsolationResult } from '../../../contracts/ports/runtime/isolation/isolationResult.ts';
import { ErrorMessage } from '../../util/errorMessage.ts';
import type { OsSandboxRunner } from "./isolationLadder/osSandboxRunner.ts";

/** 默认 vm 超时（同步段；与插件沙箱同量级）。 */
const DEFAULT_TIMEOUT_MS = 5_000;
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
   * `vm` 档：受限上下文 + V8 vm timeout。
   * @param request 请求（载荷须为 `js-source`）
   * @returns 执行结果
   */
  private runInVm<T>(request: IsolationRequest<T>): IsolationResult<T> {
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
    // 受限全局：不注入 require / process / module / globalThis / fetch（与插件沙箱同口径）。
    const sandbox: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    // R5/p22-2（P1 部分修收口）：**遮蔽 `eval` 与 `Function`**。
    //
    // 为什么文本闸门不够：`eval("im"+"port('fs')")` 的源码里没有 `import(` 这个字面序列，
    // 正则闸门看不见它——载荷于是能构造出动态 import 的 Promise，且它在 vm 之外 settle，
    // Node 22/24 默认 `--unhandled-rejections=throw` 直接终止宿主进程。文本闸门保留（挡住
    // 明文形态），同时把这两个**能凭空造出代码**的全局置为 undefined：`eval(...)` /
    // `Function(...)` 变成 TypeError，在载荷内同步失败并被下面的 catch 归为拒因。
    //
    // 诚实边界：这仍是 best-effort（`({}).constructor.constructor` 链能取回本 realm 的
    // Function），vm 从来不是安全边界——见类头。这里做到的是「不再有零成本的一行绕过」。
    sandbox['eval'] = undefined;
    sandbox['Function'] = undefined;
    // 动态 import 没有注入回调时会在**返回 Promise 之后**以宿主级错误崩掉进程（审查 P1）。
    // vm 档的载荷是自求值同步代码，直接拒绝这一类语法，比事后处理未处理 rejection 可靠。
    // 2026-11-07 审计 P1-13：旧正则 `\bimport\s*\(` 漏掉 `import/*注释*/(`——注释不是空白，
    // 于是「注释夹在关键字与括号之间」的写法直接绕过闸门。此处把空白与两种注释都纳入间隔。
    if (/\bimport(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*(?:\n|$))*\(/u.test(payload.code)) {
      return {
        ok: false,
        denied: {
          code: 'payload-unsupported',
          level: 'vm',
          reason: `vm 档禁止动态 import（没有可用的模块回调，且会以未处理 rejection 崩宿主）`,
        },
      };
    }
    // `microtaskMode: afterEvaluate` 让 Promise 微任务也受同一次 timeout 约束：
    // 否则 `Promise.then(() => { for(;;){} })` 会在 runInContext 返回后永久冻结宿主。
    const context = createContext(sandbox, { microtaskMode: 'afterEvaluate' });
    try {
      const value = new Script(`(${payload.code}\n)`, {
        filename: payload.filename ?? 'isolation-vm',
      }).runInContext(context, { timeout: request.timeoutMs ?? this.timeoutMs });
      // 载荷必须**自求值**（写成 IIFE）：返回函数说明它没被执行，而且跨 realm 调用**不受**
      // `runInContext` 的 timeout 保护（同步死循环会直接挂住宿主）——这种载荷必须拒，不能收。
      if (typeof value === 'function') {
        return {
          ok: false,
          denied: {
            code: 'payload-unsupported',
            level: 'vm',
            reason:
              `vm 载荷必须自求值（写成 \`(() => …)()\`）：返回函数说明它未被 vm 执行，且跨 realm 调用不受 vm timeout 保护`,
          },
        };
      }
      // Promise（含跨 realm thenable）不是可交付结果：它把执行推迟到 vm timeout 之外。
      //
      // 2026-12-12 CR5：`typeof value.then` 这个属性读取会**同步执行 vm 内对象上的 getter**，
      // 而此时 `runInContext` 的 timeout 已结束（`microtaskMode` 只覆盖 evaluate 期间）——
      // 载荷 `(() => ({ get then(){ for(;;){} } }))()` 一条即可永久冻结宿主。探测必须在
      // vm 内、带 timeout 地做；顺带在 vm 内挂一个空 rejection handler，避免 `eval("import(…)")`
      // 造出的 rejected Promise 变成宿主级 unhandledRejection（Node 默认会终止进程）。
      if (value !== null && (typeof value === 'object' || typeof value === 'function')) {
        sandbox['__probe__'] = value;
        let thenable = true;
        try {
          thenable = new Script(
            `(() => {
               const v = __probe__;
               if (typeof v.then !== 'function') return false;
               try { v.then(undefined, () => {}); } catch {}
               return true;
             })()`,
            { filename: 'isolation-thenable-probe' },
          ).runInContext(context, { timeout: request.timeoutMs ?? this.timeoutMs }) as boolean;
        } catch {
          // 探测超时/抛错：按不可交付拒绝（fail-closed）。
          thenable = true;
        } finally {
          delete sandbox['__probe__'];
        }
        if (thenable) {
          return {
            ok: false,
            denied: {
              code: 'payload-unsupported',
              level: 'vm',
              reason: `vm 载荷返回了 Promise/thenable：异步执行不受 vm timeout 保护，必须返回同步值`,
            },
          };
        }
      }
      return { ok: true, value: value as T, level: 'vm' };
    } catch (err) {
      return { ok: false, denied: IsolationLadder.denialOfVmError(err) };
    }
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
    // R5/p22-2：`eval` / `Function` 被遮蔽（见 runInVm）——载荷试图用它们凭空造代码时归为逃逸，
    // 而不是含糊的 trap（归因可查：这不是载荷语法错误，是被挡下的代码构造尝试）。
    if (/eval is not a function|Function is not a function/i.test(message)) {
      return {
        code: 'escape',
        level: 'vm',
        reason: `vm 档禁止 eval/Function 动态构造代码（全局已遮蔽）：${String(message)}`,
      };
    }
    return { code: 'trap', level: 'vm', reason: `vm 档执行异常：${String(message)}` };
  }
}
