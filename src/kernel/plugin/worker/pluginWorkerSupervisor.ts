import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import type {
  PluginWorkerCapabilityResponse,
  PluginWorkerHello,
PluginWorkerError,
PluginWorkerInbound,
PluginWorkerRequest,
PluginWorkerToolInvoke,
PluginWorkerToolRegistration,
} from '../../../contracts/ports/plugin/pluginWorkerProtocol.ts';
import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolResult } from '../../../contracts/ports/tool/tool/toolResult.ts';
import { processTreeKiller } from '../../adapters/tool/api/process.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import { StepCancellation } from '../../../foundation/stepCancellation.ts';
import { log } from '../../util/api/logging.ts';
import { PluginWorkerLimits } from './pluginWorkerLimits.ts';
import type { PluginWorkerCounters } from './pluginWorkerCounters.ts';
import type { PluginWorkerMetricsSnapshot } from './pluginWorkerMetrics.ts';
import type { PluginWorkerSupervisorOptions } from "./pluginWorkerSupervisor/pluginWorkerSupervisorOptions.ts";
import type { WorkerCapabilityBroker } from './workerCapabilityBroker.ts';
import { WorkerSpawnSpecBuilder } from './workerSpawnSpecBuilder.ts';
export type { PluginWorkerState } from "./pluginWorkerSupervisor/pluginWorkerState.ts";
export type { PluginWorkerSupervisorOptions } from "./pluginWorkerSupervisor/pluginWorkerSupervisorOptions.ts";
export type { PluginWorkerToolRegistrar } from "./pluginWorkerSupervisor/pluginWorkerToolRegistrar.ts";

import type { PluginWorkerToolRegistrar } from "./pluginWorkerSupervisor/pluginWorkerToolRegistrar.ts";

import type { PluginWorkerState } from "./pluginWorkerSupervisor/pluginWorkerState.ts";

/**
 * 插件 Worker 的父进程侧监督器（ADR-0012）。
 *
 * 负责 spawn/握手/请求超时/崩溃收敛/进程树终止。**不**直接接触插件代码，也**不**把宿主
 * 对象交给 Worker；工具注册通过回调交给 `RemotePlugin` 落到父进程 `ToolPort`。
 */
export class PluginWorkerSupervisor {
  /** 当前状态（供诊断/测试）。 */
  public state: PluginWorkerState = 'spawned';
  /** Worker pid（未 spawn 时为 undefined）。 */
  public pid: number | undefined;

  /** Worker 子进程句柄（退出后清空）。 */
  private child: ChildProcessWithoutNullStreams | undefined;
  /** 本次 Worker 会话标识（握手/消息校验）。 */
  private session = '';
  /** 握手 nonce（防重放/串会话）。 */
  private nonce = '';
  /** 下一个请求 id。 */
  private nextId = 1;
  /** 在途请求表（id → 结算器与超时器）。 */
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();
  /** 握手成功回调。 */
  private readyResolve: (() => void) | undefined;
  /** 握手失败回调。 */
  private readyReject: ((error: Error) => void) | undefined;
  /** 每次启动都等待本次子进程退出，不能复用前次已完成的等待。 */
  private exited: Promise<void> = Promise.resolve();
  /** 工具注册回调。 */
  private onTool: PluginWorkerToolRegistrar | undefined;
  /** 能力 broker（Worker 只能经它访问宿主能力）。 */
  private readonly broker: WorkerCapabilityBroker | undefined;
  /** 单次工具调用超时。 */
  private readonly callTimeoutMs: number;
  /** 激活/握手超时。 */
  private readonly activationTimeoutMs: number;

  /**
   * @param options 插件/Worker 配置。
   * @param metrics 宿主的计数实例，Worker 重启时沿用。
   */
  public constructor(
    private readonly options: PluginWorkerSupervisorOptions,
    private readonly metrics: PluginWorkerCounters,
    private readonly spawnSpec = new WorkerSpawnSpecBuilder(),
  ) {
    this.callTimeoutMs = options.callTimeoutMs ?? PluginWorkerLimits.DEFAULT_CALL_TIMEOUT_MS;
    this.activationTimeoutMs =
      options.activationTimeoutMs ?? PluginWorkerLimits.DEFAULT_ACTIVATION_TIMEOUT_MS;
    this.broker = options.broker;
  }

  /** 读取此宿主内同名插件的累计值。 */
  public snapshot(): PluginWorkerMetricsSnapshot {
    return this.metrics.snapshot(this.options.pluginName);
  }

  /**
   * 启动 Worker：spawn → 握手 → activate。
   * @param onTool 工具注册回调（在 activate 期间可能被调用）。
   * @returns 无返回值；任一步失败时抛错并终止 Worker。
   */
  public async start(onTool: PluginWorkerToolRegistrar): Promise<void> {
    if (this.child) throw new AttestError(ErrorCode.CONFLICT, '插件 Worker 尚未停止');
    this.onTool = onTool;
    await this.spawnWorker();
    try {
      const permissions = this.options.approvedPermissions;
      const activation = permissions === undefined ? {} : {
        name: this.options.pluginName, version: this.options.pluginVersion, permissions,
      };
      await this.request('plugin.activate', activation, this.activationTimeoutMs);
      this.state = 'ready';
      this.metrics.record(this.options.pluginName, 'activation');
    } catch (error) {
      this.fail(`ACTIVATION_TIMEOUT: ${ErrorMessage.of(error)}`);
      throw error;
    }
  }

  /**
   * 调用远程工具。
   * @param tool 插件内原始工具名。
   * @param call 工具调用。
   * @param context 工具上下文（仅传可序列化字段）。
   * @returns 工具结果；超时/崩溃返回失败结果，不重试。
   */
  public async invoke(tool: string, call: ToolCall, context: ToolContext): Promise<ToolResult> {
    StepCancellation.throwIfCancelled(context.signal);
    if (this.state !== 'ready') {
      return { callId: call.id, ok: false, error: `插件 Worker 不可用` };
    }
    const params: PluginWorkerToolInvoke = {
      callId: call.id,
      tool,
      args: call.arguments,
      context: { sessionId: context.sessionId, workspaceRoot: context.workspaceRoot },
    };
    try {
      this.metrics.record(this.options.pluginName, 'call');
      const result = (await this.request('tool.invoke', params, this.callTimeoutMs)) as ToolResult;
      return result;
    } catch (error) {
      this.metrics.record(this.options.pluginName, 'failure');
      const message = ErrorMessage.of(error);
      return { callId: call.id, ok: false, error: `插件调用失败: ${String(message)}` };
    }
  }

  /**
   * 停止 Worker（先 deactivate，超时后杀进程树）。
   * @returns 无返回值。
   */
  public async stop(): Promise<void> {
    if (this.state === 'stopped') {
      return;
    }
    const failed = this.state === 'failed';
    if (!failed) this.state = 'stopping';
    if (!failed && this.child !== undefined && this.child.exitCode === null) {
      try {
        await this.request('plugin.deactivate', {}, PluginWorkerLimits.DEACTIVATE_TIMEOUT_MS);
      } catch {
        /* 停用失败不阻断强杀 */
      }
    }
    if (this.child) {
      processTreeKiller.kill(this.child);
      const grace = Promise.withResolvers<void>();
      const timer = setTimeout(grace.resolve, PluginWorkerLimits.SHUTDOWN_GRACE_MS);
      await Promise.race([this.exited, grace.promise]);
      clearTimeout(timer);
      if (this.child) {
        this.state = 'failed';
        throw new AttestError(ErrorCode.TIMEOUT, '插件 Worker 未确认退出，保留隔离');
      }
    }
    this.rejectPending('Worker 已停止');
    if (failed) return;
    this.state = 'stopped';
    log.info('plugin.worker.metrics', {
      plugin: this.options.pluginName,
      ...this.snapshot(),
    });
  }

  /**
   * spawn Worker 并完成握手。
   * @returns 无返回值。
   */
  private async spawnWorker(): Promise<void> {
    this.session = `s_${randomBytes(8).toString('hex')}`;
    this.nonce = randomBytes(16).toString('hex');
    const workerEntry =
      this.options.workerEntry ?? fileURLToPath(new URL('./pluginWorkerMain.mjs', import.meta.url));
    const spec = this.spawnSpec.build({
      entryPath: this.options.entryPath,
      pluginName: this.options.pluginName,
      workerEntry,
      session: this.session,
      ...(this.options.sandbox !== undefined ? { sandbox: this.options.sandbox } : {}),
    });
    const child = spawn(spec.bin, spec.args, {
      cwd: dirname(this.options.entryPath),
      env: spec.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: spec.verbatim,
    });
    const exit = Promise.withResolvers<void>();
    this.exited = exit.promise;
    this.child = child;
    this.pid = child.pid;
    this.state = 'handshaking';
    const ready = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on('line', (line) => {
      if (this.child === child) this.handleLine(line);
    });
    // readline 本身**不设行上限**：一条不含换行的巨行会先被它整行读进内存，事后的
    // `line.length` 检查来不及（2026-11-10 内存审计）。这里旁路累计「未终止字节数」，
    // 超帧上限立即 fail（fail 会销毁子进程与流，readline 缓冲随之释放）。
    let unterminated = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      if (this.child !== child) return;
      for (const byte of chunk) {
        if (byte === 0x0a) {
          unterminated = 0;
          continue;
        }
        unterminated += 1;
        if (unterminated > PluginWorkerLimits.MAX_FRAME_BYTES) {
          this.fail('FRAME_TOO_LARGE: ' + `未成行的字节数超过帧上限（readline 会在整行读完前耗尽内存）`);
          return;
        }
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (this.child !== child) return;
      log.warn('plugin.worker.stderr', {
        plugin: this.options.pluginName,
        text: chunk.toString('utf8').slice(0, 500),
      });
    });
    child.on('exit', (code, signal) => {
      exit.resolve();
      rl.close();
      if (this.child !== child) return;
      if (this.state !== 'stopped' && this.state !== 'stopping') {
        this.fail(`WORKER_CRASHED: code=${String(code)} signal=${String(signal)}`);
      }
      this.child = undefined;
    });
    child.on('error', (error) => {
      if (this.child === child) this.fail(`WORKER_CRASHED: ${error.message}`);
    });
    this.send({
      v: 1,
      kind: 'hello',
      session: this.session,
      nonce: this.nonce,
      plugin: { name: this.options.pluginName, version: this.options.pluginVersion ?? '0.0.0' },
    });
    const timer = setTimeout(() => {
      this.fail('ACTIVATION_TIMEOUT: ' + `握手超时`);
    }, this.activationTimeoutMs);
    try {
      await ready;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 解析一行协议消息。
   * @param line 原始行。
   * @returns 无返回值。
   */
  private handleLine(line: string): void {
    if (line.length === 0) return;
    if (line.length > PluginWorkerLimits.MAX_FRAME_BYTES) {
      this.fail('INVALID_FRAME: ' + `帧超过上限`);
      return;
    }
    let message: PluginWorkerInbound;
    try {
      message = JSON.parse(line) as PluginWorkerInbound;
    } catch {
      this.fail('INVALID_FRAME: ' + `JSON 解析失败`);
      return;
    }
    if (message.v !== 1 || message.session !== this.session) {
      this.fail('VERSION_MISMATCH: ' + `协议版本/会话不匹配`);
      return;
    }
    if (message.kind === 'res') {
      this.settle(message.id, message);
      return;
    }
    if (message.kind === 'evt') {
      void this.handleEvent(message.method, message.params);
      return;
    }
    if (message.kind === 'cap') {
      const broker = this.broker;
      if (broker === undefined) {
        this.send({
          v: 1,
          session: message.session,
          kind: 'capres',
          id: message.id,
          ok: false,
          error: { code: 'UNAUTHORIZED_CAPABILITY', message: `未配置能力 broker` },
        });
        return;
      }
      void broker
        .call({ capability: message.capability, method: message.method, params: message.params })
        .then((result) => {
          this.send({
            v: 1,
            session: message.session,
            kind: 'capres',
            id: message.id,
            ok: true,
            result,
          });
        })
        .catch((error: unknown) => {
          this.send({
            v: 1,
            session: message.session,
            kind: 'capres',
            id: message.id,
            ok: false,
            error: {
              code: 'UNAUTHORIZED_CAPABILITY',
              message: ErrorMessage.of(error),
            },
          });
        });
    }
  }

  /**
   * 处理 Worker 事件。
   * @param method 事件名。
   * @param params 参数。
   * @returns 无返回值。
   */
  private async handleEvent(method: string, params: unknown): Promise<void> {
    if (method === 'ready') {
      const ready = params as { nonce?: string; pid?: number };
      if (ready.nonce !== this.nonce) {
        this.fail('VERSION_MISMATCH: ' + `握手 nonce 不匹配`);
        return;
      }
      this.pid = ready.pid ?? this.pid;
      this.readyResolve?.();
      return;
    }
    if (method === 'tool.register') {
      const session = this.session;
      try {
        await this.onTool?.(params as PluginWorkerToolRegistration);
      } catch (error) {
        if (session === this.session) this.fail(`INVALID_TOOL: ${ErrorMessage.of(error)}`);
      }
      return;
    }
    if (method === 'log') {
      const entry = params as { message?: string };
      log.info('plugin.worker.log', {
        plugin: this.options.pluginName,
        message: String(entry.message ?? '').slice(0, 500),
      });
      return;
    }
    if (method === 'fault') {
      const fault = params as PluginWorkerError;
      this.fail(`WORKER_CRASHED: ${fault.message ?? `插件自报故障`}`);
    }
  }

  /**
   * 发送请求并等待响应（带超时；超时即杀 Worker）。
   * @param method 方法名。
   * @param params 参数。
   * @param timeoutMs 超时。
   * @returns 响应结果。
   */
  private request(
    method: PluginWorkerRequest['method'],
    params: unknown,
    timeoutMs: number,
  ): Promise<unknown> {
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.fail('CALL_TIMEOUT: ' + `${String(method)} 超过 ${String(timeoutMs)}ms`);
        reject(new Error(`CALL_TIMEOUT: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ v: 1, session: this.session, kind: 'req', id, method, params });
    });
  }

  /**
   * 结算一个响应。
   * @param id 请求 id。
   * @param message 响应。
   * @returns 无返回值。
   */
  private settle(id: number, message: Extract<PluginWorkerInbound, { kind: 'res' }>): void {
    const entry = this.pending.get(id);
    if (entry === undefined) return;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    if (message.ok) {
      entry.resolve(message.result);
    } else {
      entry.reject(new Error(`${message.error.code}: ${message.error.message}`));
    }
  }

  /**
   * 发送一条消息。
   * @param message 消息。
   * @returns 无返回值。
   */
  private send(message: PluginWorkerHello | PluginWorkerRequest | PluginWorkerCapabilityResponse): void {
    // 能力调用完成时可能已经重启。响应必须留在发起该请求的会话。
    if (message.session !== this.session) return;
    try {
      this.child?.stdin.write(`${JSON.stringify(message)}\n`);
    } catch (error) {
      this.fail(`WORKER_CRASHED: ${ErrorMessage.of(error)}`);
    }
  }

  /**
   * 标记失败并终止子进程树。
   * @param reason 失败原因。
   * @returns 无返回值。
   */
  private fail(reason: string): void {
    if (this.state === 'failed' || this.state === 'stopped') return;
    this.state = 'failed';
    this.metrics.record(this.options.pluginName, 'crash');
    this.readyReject?.(new Error(reason));
    this.rejectPending(reason);
    if (this.child !== undefined) {
      processTreeKiller.kill(this.child);
    }
  }

  private rejectPending(reason: string): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
  }
}
