/**
 * 代码沙箱 Worker 入口（与 `CodeInterpreter` 的协议一一对应）。
 *
 * ## 为什么必须有这个文件
 *
 * `CodeInterpreter.run` 用 `WorkerEntryUrl.resolve(import.meta.url, 'codeSandboxWorker')`
 * 拉起本入口；2026-11-10 审计发现该文件**根本不存在** ⇒ `run_code` 工具在模型侧恒失败
 * （Worker 构造异步报 ERR_MODULE_NOT_FOUND，工具却仍注册在工具表里）。本文件补齐入口，
 * 并把「程序内可用能力」限定为协议里的三个全局：
 *
 *  - `call(name, args)`：向宿主请求执行一次工具调用（宿主侧过门禁），返回输出文本；
 *    失败时抛 `Error`，程序可自行 `try/catch`；
 *  - `log(value)`：追加一行日志（进入最终输出）；
 *  - `console.log/info/warn/error`：`log` 的别名（模型习惯写法，避免无谓失败）。
 *
 * ## 内存边界（fail-closed）
 *
 * 程序是模型写的，日志量不可信：本入口对累计日志做字符预算（超出后只保留尾部并标注
 * 截断），结果输出同样截断。宿主侧 `CodeInterpreter` 还有一层独立预算——两层都必要：
 * Worker 先崩之前先把内存钉住，宿主再兜住恶意/异常实现。
 *
 * ## 执行方式
 *
 * 程序体按 **async 函数体** 求值（支持顶层 `await call(...)`）。这不是安全边界：
 * 隔离靠 worker 线程 + 硬超时 terminate；`eval`/`Function` 仍可在 Worker 内使用，
 * 这正是「沙箱是资源边界，不是能力边界」的既有定位。
 */
import { parentPort, workerData, type MessagePort } from 'node:worker_threads';
import { KernelTexts } from '../../../util/kernelTexts.ts';

/** 沙箱 → 宿主的消息（与 `CodeInterpreter` 的 `SandboxMessage` 对称）。 */
type SandboxToHost =
  | {
      readonly kind: 'call';
      readonly seq: number;
      readonly name: string;
      readonly args: Record<string, unknown>;
    }
  | { readonly kind: 'log'; readonly text: string }
  | { readonly kind: 'done'; readonly ok: boolean; readonly output: string };

/** 宿主 → 沙箱的回执。 */
interface HostReply {
  readonly kind: 'result';
  readonly seq: number;
  readonly ok: boolean;
  readonly output?: string;
  readonly error?: string;
}

/** 入口参数（`workerData`）。 */
interface SandboxWorkerData {
  readonly code?: unknown;
}

/**
 * 代码沙箱 Worker（纯静态类：入口由模块顶层启动，禁止实例化）。
 */
export class CodeSandboxWorker {
  /** 累计日志字符预算（超出后只保留尾部）。 */
  public static readonly MAX_LOG_CHARS = 256 * 1024;

  /** 单条日志字符上限（防止一条巨串先占满预算）。 */
  public static readonly MAX_LINE_CHARS = 8 * 1024;

  /** 最终输出字符上限。 */
  public static readonly MAX_OUTPUT_CHARS = 256 * 1024;

  /** 截断标记（保留在尾部，便于模型知道「还有内容没显示」）。 */
  private static truncated(): string {
    return KernelTexts.get('codeSandboxWorker.text.1');
  }

  private constructor() {}

  /**
   * 启动沙箱：挂监听、定义全局能力、执行程序体。
   * @param port 与宿主通信的端口（生产为 `parentPort`，测试可注入假端口）。
   * @param code 待执行的程序体（async 函数体语义）。
   * @returns 无返回值（结果经 `done` 消息回传）。
   */
  public static start(port: MessagePort, code: string): void {
    const pending = new Map<
      number,
      { readonly resolve: (value: string) => void; readonly reject: (error: Error) => void }
    >();
    const logs: string[] = [];
    let logChars = 0;
    let seq = 0;

    const appendLog = (value: unknown): void => {
      const raw = CodeSandboxWorker.textOf(value);
      const line = raw.length > CodeSandboxWorker.MAX_LINE_CHARS
        ? `${raw.slice(0, CodeSandboxWorker.MAX_LINE_CHARS)}${KernelTexts.get('codeSandboxWorker.text.2')}`
        : raw;
      logs.push(line);
      logChars += line.length;
      while (logChars > CodeSandboxWorker.MAX_LOG_CHARS && logs.length > 1) {
        const dropped = logs.shift() ?? '';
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

    const consoleShim = {
      log: (value: unknown): void => appendLog(value),
      info: (value: unknown): void => appendLog(value),
      warn: (value: unknown): void => appendLog(value),
      error: (value: unknown): void => appendLog(value),
    };

    port.on('message', (reply: HostReply) => {
      if (reply.kind !== 'result') return;
      const waiter = pending.get(reply.seq);
      if (waiter === undefined) return;
      pending.delete(reply.seq);
      if (reply.ok) {
        waiter.resolve(reply.output ?? '');
      } else {
        waiter.reject(new Error(reply.error ?? KernelTexts.get('codeSandboxWorker.text.3')));
      }
    });

    const run = async (): Promise<void> => {
      try {
        const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (
          ...args: string[]
        ) => (...values: unknown[]) => Promise<unknown>;
        const program = new AsyncFunction('call', 'log', 'console', code);
        const returned = await program(call, appendLog, consoleShim);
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
      }
    };
    void run();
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

  /**
   * 任意值 → 文本（对象走 JSON，避免 `[object Object]` 丢失信息）。
   * @param value 程序传入的值。
   * @returns 文本表示。
   */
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

  /**
   * 归整工具实参：只接受普通对象，其余一律空对象（宿主侧还要过形状守卫）。
   * @param args 程序传入的实参。
   * @returns 普通对象或空对象。
   */
  private static argsOf(args: unknown): Record<string, unknown> {
    if (typeof args !== 'object' || args === null || Array.isArray(args)) return {};
    return args as Record<string, unknown>;
  }
}

const entryPort = parentPort;
if (entryPort !== null) {
  const data = workerData as SandboxWorkerData | null;
  CodeSandboxWorker.start(entryPort, String(data?.code ?? ''));
}
