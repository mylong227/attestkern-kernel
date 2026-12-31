import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import { Manifest, type PluginManifest } from './manifest.ts';
import type { Plugin } from '../../contracts/ports/plugin/plugin.ts';
import type { ToolHandler } from '../../contracts/ports/tool/toolHandler.ts';
import type { ToolDefinition } from '../../contracts/ports/tool/tool/toolDefinition.ts';
import type { RegistrarToolPort } from './pluginServiceContainer/registrarToolPort.ts';
import type { AsyncFileLock } from '../util/api/locks.ts';
import { PluginDeadline } from './pluginDeadline.ts';
import { PluginWorkerLimits } from './worker/pluginWorkerLimits.ts';

/** 一次启动拥有的处理器与租约。旧处理器不能因同名插件重启而再次可用。 */
export class PluginActivation {
  public readonly tools = new Set<string>();
  public readonly meta: Plugin['meta'];
  private declared: PluginManifest['contributions'];
  private readonly requests = new Set<Promise<unknown>>();
  private startup?: Promise<boolean | void>;
  private ready = false;
  private stopping = false;
  private retiring = false;
  private stopped = false;
  private shutdown?: Promise<void>;

  public constructor(
    public readonly plugin: Plugin,
    approved: { readonly meta: Plugin['meta']; readonly contributions: PluginManifest['contributions'] },
    public readonly binding?: {
      readonly artifact: string;
      readonly releaseId: string;
      readonly worker: boolean;
      readonly lease: AsyncFileLock;
      readonly beforeReady?: () => void;
    },
  ) {
    this.meta = approved.meta;
    this.declared = structuredClone(approved.contributions);
  }

  public get inFlight(): number {
    return this.requests.size;
  }

  public get accepting(): boolean {
    return this.ready && !this.quarantined && !this.stopped;
  }

  public get quarantined(): boolean {
    return this.stopping || this.retiring;
  }

  /** 整栈关闭不可再接单，区别于热切换排空超时后允许旧实例继续服务。 */
  public retire(): void {
    this.retiring = true;
  }

  /** 只有启动、健康检查和能力核对都完成后才接收业务。 */
  public async start(apply: () => Promise<void> | void, registered: () => NonNullable<PluginManifest['contributions']>): Promise<void> {
    const deadline = new PluginDeadline();
    this.startup = Promise.resolve().then(apply);
    await deadline.wait(this.startup);
    const check = this.plugin.healthCheck;
    if (check !== undefined) {
      if (typeof check !== 'function') throw new AttestError(ErrorCode.INVALID_ARGUMENT, '插件健康检查必须是函数');
      this.startup = Promise.resolve(check.call(this.plugin));
      if (await deadline.wait(this.startup) !== true) throw new AttestError(ErrorCode.NOT_READY, '插件健康检查失败');
    }
    this.assertRegistering();
    const actual = registered();
    if (this.declared && (!Manifest.sameSet(actual.tools, this.declared.tools) || !Manifest.sameSet(actual.rpc, this.declared.rpc))) {
      throw new AttestError(ErrorCode.NOT_READY, '插件贡献与声明不一致');
    }
    // 旧包没有声明时，仅允许受管 Worker 重绑启动时已登记的能力。
    if (this.binding) this.declared ??= actual;
    this.binding?.beforeReady?.();
    this.ready = true;
  }

  public assertContribution(kind: 'tools' | 'rpc', name: string): void {
    this.assertRegistering();
    if (this.declared && !this.declared[kind].includes(name)) {
      throw new AttestError(ErrorCode.PERMISSION_DENIED, '插件贡献超出批准的声明');
    }
  }

  public assertRegistering(): void {
    this.binding?.lease.guard();
    if (this.quarantined || this.stopped) {
      throw new AttestError(ErrorCode.NOT_READY, '插件已停止接收请求');
    }
  }

  public async invoke<T>(call: () => Promise<T>): Promise<T> {
    this.assertRegistering();
    if (!this.ready) throw new AttestError(ErrorCode.NOT_READY, '插件尚未完成启动');
    const request = Promise.resolve().then(call);
    this.requests.add(request);
    try {
      return await request;
    } finally {
      this.requests.delete(request);
    }
  }

  /** 停止接单并等待在途调用。effect 已开始后即使超时也不再放行。 */
  public async stop(): Promise<void> {
    this.stopping = true;
    const deadline = new PluginDeadline(undefined, PluginWorkerLimits.DEACTIVATE_TIMEOUT_MS);
    try {
      await deadline.wait(Promise.allSettled(this.requests));
    } catch (error) {
      this.stopping = false;
      throw error;
    }
    // Promise.race 超时并不取消 apply。等迟到的启动落定后再清理，期间保留租约。
    this.shutdown ??= Promise.allSettled([this.startup]).then(() => this.plugin.effect?.());
    await deadline.wait(this.shutdown);
  }

  public release(): void {
    this.stopped = true;
    this.binding?.lease.release();
  }

  public registerTool(port: RegistrarToolPort, definition: ToolDefinition, handler: ToolHandler): void {
    this.assertContribution('tools', definition.name);
    if (port.list().some((item) => item.name === definition.name)) {
      throw new AttestError(ErrorCode.CONFLICT, '插件工具名已被占用');
    }
    port.register!(definition, (call, context) => this.invoke(() => handler(call, context)));
    this.tools.add(definition.name);
  }

  public unregisterTool(port: RegistrarToolPort, name: string): boolean {
    if (!this.tools.has(name)) return false;
    // Worker 监督器会在重启后注销并重绑同名处理器。受管本地插件须保持就绪时的贡献。
    if (this.accepting && this.binding && !this.binding.worker) return false;
    const removed = port.unregister!(name);
    if (removed) this.tools.delete(name);
    return removed;
  }
}
