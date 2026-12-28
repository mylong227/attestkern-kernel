/**
 * `vm` 档执行 Worker（`IsolationLadder` 的独立线程侧）。
 *
 * ## 为什么必须另起线程（2026-12-12 CR P1，R5/p22-2 未闭环）
 *
 * `node:vm` 的 `timeout` 只覆盖 `runInContext` 的同步段；载荷可以：
 *  - 创建后**丢弃**一个 rejected Promise（`Promise.reject(...)` 不返回）⇒ 宿主级
 *    `unhandledRejection`，Node 22/24 默认直接终止进程；
 *  - 用 `({}).constructor.constructor("im"+"port(...)")()` 绕过文本闸门与 `eval` 遮蔽，
 *    在宿主 realm 触发 `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING` ⇒ 宿主级
 *    `uncaughtException`。
 *
 * 这些事件都发生在 `runInContext` 返回之后，主线程的 `try/catch` 接不住。把执行放进
 * Worker 后，崩溃只带走执行线程；主线程收到失败消息后按 `trap`/`escape` 拒因收口，
 * 内核进程不再被一条资产载荷带走。
 *
 * ## 边界
 *
 * Worker + `node:vm` 仍**不是**安全边界（跨 realm 的构造器链仍可能拿到本 realm 的
 * Function）；它解决的是**可用性**：未处理 rejection / 动态 import 崩溃不再穿透宿主。
 * 强隔离仍需 `os-sandbox` / `wasm` 档。
 */
import { parentPort, workerData, type MessagePort } from 'node:worker_threads';
import { createContext, Script } from 'node:vm';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import type { IsolationVmWorkerData } from './isolationVmWorker/isolationVmWorkerData.ts';
import type { IsolationVmWorkerMessage } from './isolationVmWorker/isolationVmWorkerMessage.ts';

/**
 * vm 执行 Worker（入口脚本的实现；导出仅为覆盖判据可直接调用 `start`，不是公开 API 面）。
 */
export class IsolationVmWorker {
  /**
   * 动态 import 文本闸门：挡住明文形态（`import(` / 注释夹层）。
   *
   * 这不是完整语法门禁——`({}).constructor.constructor("im"+"port(...)")` 仍可绕过；
   * 该路径由 Worker 的进程级异常处理兜底，宿主不会再被带走。
   */
  private static readonly IMPORT_PATTERN =
    /\bimport(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*(?:\n|$))*\(/u;

  private readonly failures: Pick<NodeJS.EventEmitter, 'on' | 'off'>;
  private readonly timers: Pick<typeof globalThis, 'setTimeout' | 'clearTimeout'>;

  public constructor(
    failures: Pick<NodeJS.EventEmitter, 'on' | 'off'>,
    timers = { setTimeout, clearTimeout },
  ) {
    this.failures = failures;
    this.timers = timers;
  }

  /**
   * 启动 Worker 侧执行：挂进程级兜底、建受限上下文、求值并回传。
   *
   * @param port 与宿主通信的端口（生产为 `parentPort`）。
   * @param data 源码 / 文件名 / 超时。
   * @returns 无返回值（结果经 `port.postMessage` 回传）。
   */
  public start(port: Pick<MessagePort, 'postMessage'> | null, data: IsolationVmWorkerData): void {
    if (port === null) return;
    let timer: NodeJS.Timeout | undefined;
    let settled = false;
    const settle = (message: IsolationVmWorkerMessage): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) this.timers.clearTimeout(timer);
      this.failures.off('uncaughtException', onException);
      this.failures.off('unhandledRejection', onRejection);
      try {
        port.postMessage(message);
      } catch (error) {
        // 结构化克隆失败（函数 / symbol 等）同样必须回传，不能静默悬死宿主。
        port.postMessage({
          kind: 'failure',
          reason: `隔离结果无法回传：${String(ErrorMessage.of(error))}`,
        } satisfies IsolationVmWorkerMessage);
      }
    };
    // 进程级兜底：这两类事件发生在 runInContext 返回之后，主线程接不住。
    const onException = (error: unknown): void => {
      settle({ kind: 'failure', reason: `未捕获异常：${String(ErrorMessage.of(error))}` });
    };
    const onRejection = (reason: unknown): void => {
      settle({ kind: 'failure', reason: `未处理的 Promise 拒绝：${String(ErrorMessage.of(reason))}` });
    };
    this.failures.on('uncaughtException', onException);
    this.failures.on('unhandledRejection', onRejection);
    try {
      timer = this.run(data, settle);
    } catch (error) {
      const message = ErrorMessage.of(error);
      if (/timed out|timeout/i.test(message)) {
        settle({
          kind: 'denied',
          code: 'timeout',
          reason: `vm 档执行超时（同步段被 V8 中止）：${String(message)}`,
        });
        return;
      }
      settle({ kind: 'failure', reason: message });
    }
  }

  /**
   * 在受限上下文里求值，并按同一份判据回传结果。
   *
   * @param data 源码 / 文件名 / 超时。
   * @param settle 一次性结算函数。
   * @returns 延迟回传的定时器，失败先到时由调用方取消。
   */
  private run(
    data: IsolationVmWorkerData,
    settle: (message: IsolationVmWorkerMessage) => void,
  ): NodeJS.Timeout | undefined {
    if (IsolationVmWorker.IMPORT_PATTERN.test(data.code)) {
      settle({
        kind: 'denied',
        code: 'payload-unsupported',
        reason: `vm 档禁止动态 import（没有可用的模块回调，且会以未处理 rejection 崩宿主）`,
      });
      return;
    }
    // 受限全局：不注入 require / process / module / globalThis / fetch；遮蔽两个能凭空造代码的全局。
    const sandbox: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    sandbox['eval'] = undefined;
    sandbox['Function'] = undefined;
    const context = createContext(sandbox, { microtaskMode: 'afterEvaluate' });
    const value = new Script(`(${data.code}\n)`, { filename: data.filename }).runInContext(context, {
      timeout: data.timeoutMs,
    });
    // 载荷必须自求值：返回函数说明它没被执行，且跨 realm 调用不受 vm timeout 保护。
    if (typeof value === 'function') {
      settle({
        kind: 'denied',
        code: 'payload-unsupported',
        reason:
          `vm 载荷必须自求值（写成 \`(() => …)()\`）：返回函数说明它未被 vm 执行，且跨 realm 调用不受 vm timeout 保护`,
      });
      return;
    }
    // Promise / thenable 不是可交付结果；探测在 vm 内、带 timeout 地做（then getter 可执行死循环）。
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
        ).runInContext(context, { timeout: data.timeoutMs }) as boolean;
      } catch {
        // 探测超时/抛错：按不可交付拒绝（fail-closed）。
        thenable = true;
      } finally {
        delete sandbox['__probe__'];
      }
      if (thenable) {
        settle({
          kind: 'denied',
          code: 'payload-unsupported',
          reason: `vm 载荷返回了 Promise/thenable：异步执行不受 vm timeout 保护，必须返回同步值`,
        });
        return;
      }
    }
    // 给「丢弃的 rejected Promise / 异步 import 崩溃」一个事件循环回合：进程级兜底先结算失败，
    // 成功路径只在没有失败时回传，避免把「刚炸过的载荷」报成 ok:true。
    return this.timers.setTimeout(() => {
      settle({ kind: 'ok', value });
    }, 0);
  }
}

new IsolationVmWorker(process).start(parentPort, workerData as IsolationVmWorkerData);
