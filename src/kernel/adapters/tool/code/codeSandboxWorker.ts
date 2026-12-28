/**
 * 代码沙箱 Worker 入口：程序体在 `node:vm` 上下文里求值，上下文**只**有
 * `call` / `log` / `console` 三个入口，且关掉 `codeGeneration`（`eval` / `Function` /
 * 动态 `import()` 均不可用）；桥接函数先由上下文内脚本包裹再暴露，宿主函数不进上下文
 * 原型链，因此 `call.constructor('return process')()` 拿不到宿主权限。日志与输出有界；
 * 资源边界仍由 worker 线程 + 硬超时 terminate 兜底（vm 不是强安全边界）。
 */
import { createContext, runInContext } from 'node:vm';
import { parentPort, workerData } from 'node:worker_threads';
import type { SandboxToHost } from "./codeSandboxWorker/sandboxToHost.ts";
import type { HostReply } from "./codeSandboxWorker/hostReply.ts";
import type { SandboxWorkerData } from "./codeSandboxWorker/sandboxWorkerData.ts";

/** 每个沙箱独立监听宿主端口，程序结束时解除订阅。 */
export class CodeSandboxWorker {
  /** 累计日志字符预算（超出后只保留尾部）。 */
  public static readonly MAX_LOG_CHARS = 256 * 1024;

  /** 单条日志字符上限（防止一条巨串先占满预算）。 */
  public static readonly MAX_LINE_CHARS = 8 * 1024;

  /** 最终输出字符上限。 */
  public static readonly MAX_OUTPUT_CHARS = 256 * 1024;

  /** 截断标记（保留在尾部，便于模型知道「还有内容没显示」）。 */
  private static truncated(): string {
    return `\n…[输出已截断]`;
  }

  private readonly port: {
    on(event: 'message', listener: (reply: HostReply) => void): void;
    off(event: 'message', listener: (reply: HostReply) => void): void;
    postMessage(message: SandboxToHost): void;
  };

  public constructor(port: CodeSandboxWorker['port']) {
    this.port = port;
  }

  /**
   * 启动沙箱：挂监听、定义全局能力、执行程序体。
   * @param code 待执行的程序体（async 函数体语义）。
   * @returns 无返回值（结果经 `done` 消息回传）。
   */
  public start(code: string): void {
    const port = this.port;
    const pending = new Map<
      number,
      { readonly resolve: (value: string) => void; readonly reject: (reason: string) => void }
    >();
    const logs: string[] = [];
    let logChars = 0;
    let seq = 0;

    const appendLog = (value: unknown): void => {
      const raw = CodeSandboxWorker.textOf(value);
      const line = raw.length > CodeSandboxWorker.MAX_LINE_CHARS
        ? `${raw.slice(0, CodeSandboxWorker.MAX_LINE_CHARS)}${`…[单行截断]`}`
        : raw;
      logs.push(line);
      logChars += line.length;
      while (logChars > CodeSandboxWorker.MAX_LOG_CHARS && logs.length > 1) {
        const dropped = logs.shift() as string;
        logChars -= dropped.length;
      }
      port.postMessage({ kind: 'log', text: line } satisfies SandboxToHost);
    };

    const call = (name: string, args?: unknown): Promise<string> =>
      new Promise<string>((resolve, reject) => {
        const id = seq;
        seq += 1;
        pending.set(id, { resolve, reject });
        port.postMessage({
          kind: 'call',
          seq: id,
          name,
          args: CodeSandboxWorker.argsOf(args),
        } satisfies SandboxToHost);
      });

    const onReply = (reply: HostReply): void => {
      if (reply.kind !== 'result') return;
      const waiter = pending.get(reply.seq);
      if (waiter === undefined) return;
      pending.delete(reply.seq);
      if (reply.ok) {
        waiter.resolve(reply.output ?? '');
      } else {
        // 只回传**原始类型**：宿主 Error/Promise 一旦进入 vm 上下文，程序体可经
        // `value.constructor.constructor` 拿到宿主 realm 的 Function（跨 realm 逃逸）。
        // 上下文内由 `call` 外壳重新构造 context-realm 的 Error（见 runProgram）。
        waiter.reject(reply.error ?? `工具调用失败`);
      }
    };
    port.on('message', onReply);

    const run = async (): Promise<void> => {
      try {
        const returned = await this.runProgram(code, call, appendLog);
        const returnedText = returned === undefined ? '' : CodeSandboxWorker.textOf(returned);
        port.postMessage({
          kind: 'done',
          ok: true,
          output: CodeSandboxWorker.renderOutput(logs, returnedText),
        } satisfies SandboxToHost);
      } catch (error) {
        const reason = error instanceof Error ? error.stack ?? error.message : String(error);
        port.postMessage({
          kind: 'done',
          ok: false,
          output: CodeSandboxWorker.renderOutput(logs, reason),
        } satisfies SandboxToHost);
      } finally {
        port.off('message', onReply);
        pending.clear();
      }
    };
    void run();
  }

  /**
   * 在隔离上下文里求值程序体：桥接函数由上下文内脚本包成上下文函数后挂到 `globalThis`，
   * 宿主函数随即从全局删除（闭包仍持有），原型链逃逸只能拿到被 `codeGeneration` 拒绝的
   * 上下文 `Function`；`import()` 没有回调同样被拒。
   * @param code 程序体（async 函数体）。
   * @param call 宿主工具调用桥。
   * @param log 宿主日志桥。
   * @returns 程序返回值（已 await）。
   */
  private runProgram(
    code: string,
    call: (name: string, args?: unknown) => Promise<string>,
    log: (value: unknown) => void,
  ): Promise<unknown> {
    const context = createContext(Object.create(null), {
      codeGeneration: { strings: false, wasm: false },
      name: 'run_code',
    });
    const bridge = { call, log };
    (context as Record<string, unknown>)['__bridge'] = bridge;
    runInContext(
      `{
        const bridge = globalThis.__bridge;
        // 外壳必须是**上下文 realm 的 async 函数**：await 把宿主 Promise 收敛成原始值，
        // 失败时用上下文 Error 重建（宿主对象不得穿过边界）。否则程序体可经返回值的
        // constructor.constructor 拿到宿主 Function，绕过 codeGeneration 限制。
        globalThis.call = async (name, args) => {
          try {
            return await bridge.call(String(name), args);
          } catch (error) {
            const failure = new Error(typeof error === 'string' ? error : String(error));
            throw failure;
          }
        };
        globalThis.log = (value) => { bridge.log(value); };
        globalThis.console = { log: globalThis.log, info: globalThis.log, warn: globalThis.log, error: globalThis.log };
        delete globalThis.__bridge;
      }`,
      context,
    );
    return runInContext(`(async () => {\n${code}\n})()`, context, {
      filename: 'run_code.js',
    }) as unknown as Promise<unknown>;
  }

  /**
   * 渲染最终输出：日志 + 返回值（有界）。
   * @param logs 已累计日志行。
   * @param tail 返回值或错误文本。
   * @returns 拼接后的输出（超预算截断）。
   */
  private static renderOutput(logs: readonly string[], tail: string): string {
    const body = tail === '' ? logs.join('\n') : [...logs, tail].join('\n');
    if (body.length <= CodeSandboxWorker.MAX_OUTPUT_CHARS) return body;
    return body.slice(0, CodeSandboxWorker.MAX_OUTPUT_CHARS) + CodeSandboxWorker.truncated();
  }

  /** 任意值 → 文本（对象走 JSON，避免 `[object Object]` 丢失信息）。 */
  private static textOf(value: unknown): string {
    if (typeof value === 'string') return value;
    if (value === undefined) return 'undefined';
    if (value === null) return 'null';
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
      return String(value);
    }
    try {
      return JSON.stringify(value) ?? String(value);
    } catch {
      return String(value);
    }
  }

  /** 归整工具实参：只接受普通对象，其余一律空对象（宿主侧还要过形状守卫）。 */
  private static argsOf(args: unknown): Record<string, unknown> {
    if (typeof args !== 'object' || args === null || Array.isArray(args)) return {};
    return args as Record<string, unknown>;
  }
}

const entryPort = parentPort;
if (entryPort !== null) {
  const data = workerData as SandboxWorkerData | null;
  new CodeSandboxWorker(entryPort).start(String(data?.code ?? ''));
}
