import { PluginActivation } from './pluginActivation.ts';
import { ALL_PERMISSIONS } from './permission.ts';
import { Manifest, type PluginManifest } from './manifest.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { ServiceKeys } from '../../contracts/ports/composition/serviceKeys.ts';
import type { ContainerPort } from '../../contracts/ports/runtime/containerPort.ts';
import type { Plugin } from '../../contracts/ports/plugin/plugin.ts';
import type { PluginApplyContext } from '../../contracts/ports/plugin/pluginApplyContext.ts';
import type { PermissionGate } from './permissionGate.ts';
import type { ToolPort } from '../../contracts/ports/tool/tool/toolPort.ts';
import { log } from '../util/api/logging.ts';
import { PluginServiceContainer } from './pluginServiceContainer.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * @beta
 * 插件管理器：注册/启动/卸载；依赖注入"就绪后再启动"，effect 逆序清理。
 */
export class PluginManager {
  private readonly started = new Set<string>();
  private readonly starting = new Set<string>();
  private readonly pending = new Map<string, (() => void)[]>();
  /** 记录每个插件 apply 期间注册的工具名（用于卸载时精准回收，避免孤儿工具残留）。 */
  private readonly activations = new Map<string, PluginActivation>();
  /** 插件贡献的 RPC 方法（manifest 须声明 'rpc.register' 危险权限；卸载时随插件回收）。 */
  private readonly pluginRpc = new Map<
    string,
    { readonly plugin: string; readonly handler: (params: Record<string, unknown>) => Promise<unknown> }
  >();
  /** 宿主保留 RPC 方法集提供器（内核方法名冲突检测；apply 前由宿主注入）。 */
  private reservedRpcProvider: (() => ReadonlySet<string>) | undefined;

  /**
   * @param container 服务容器
   * @param gate 可选权限门禁；提供则注册时校验插件声明的权限，超白名单即拒绝（fail-closed）。
   */
  public constructor(
    private readonly container: ContainerPort,
    private readonly gate?: PermissionGate,
  ) {}

  /** 注入「宿主保留 RPC 方法集」提供器（在插件 apply 前调用；用于内核方法名冲突检测）。 */
  public setReservedRpcProvider(provider: () => ReadonlySet<string>): void {
    this.reservedRpcProvider = provider;
  }

  /** 查询插件贡献的 RPC 处理器（宿主分发兜底用；无则 undefined）。 */
  public rpcHandlerOf(method: string): ((params: Record<string, unknown>) => Promise<unknown>) | undefined {
    return this.pluginRpc.get(method)?.handler;
  }

  /** 插件贡献的 RPC 方法清单（宿主 `rpc.list` 内省用；method → 插件名）。 */
  public rpcMethods(): readonly { method: string; plugin: string }[] {
    return [...this.pluginRpc].map(([method, owner]) => ({ method, plugin: owner.plugin }));
  }

  /** 导入之前对照宿主上限，注册时复核实际加载元数据。 */
  public assertAllowed(manifest: PluginManifest): void {
    const permissions = Manifest.validateManifestPermissions(manifest);
    this.gate?.assertAllowed(manifest.name, permissions);
  }

  public permissions(): readonly string[] {
    return ALL_PERMISSIONS.filter((permission) => this.gate?.check([permission]).allowed !== false);
  }

  public inspect(name: string, declared?: PluginManifest['contributions']) {
    const active = this.activations.get(name);
    const tools = [...(active?.tools ?? [])].sort();
    const rpc = this.rpcMethods().filter((entry) => entry.plugin === name).map((entry) => entry.method).sort();
    const existing = this.tryGetTools()?.list().map((tool) => tool.name) ?? [];
    const conflicts = [
      ...(declared?.tools ?? []).filter((tool) => !tools.includes(tool) && existing.includes(tool)),
      ...(declared?.rpc ?? []).filter((method) =>
        this.reservedRpcProvider?.().has(method) || (!rpc.includes(method) && this.pluginRpc.has(method))),
    ];
    return {
      tools, rpc, conflicts, inFlight: active?.inFlight ?? 0,
      artifact: active?.binding?.artifact, releaseId: active?.binding?.releaseId, permissions: active?.meta.permissions ?? [],
    };
  }

  /** 注册插件；先过权限门禁，依赖就绪则立即启动（await 等待启动完成）。
   * @returns 无返回值。
   */
  public async register(plugin: Plugin, binding?: PluginActivation['binding'], manifest?: PluginManifest): Promise<void> {
    const meta = { ...plugin.meta };
    const { name } = meta;
    const permissions = Object.freeze([...(meta.permissions ?? [])]);
    if (manifest && (name !== manifest.name ||
        (meta.version !== undefined && meta.version !== manifest.version) ||
        !Manifest.sameSet(permissions, manifest.permissions ?? []))) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, '插件加载元数据与批准的清单不一致');
    }
    if (this.activations.has(name)) {
      throw new AttestError(ErrorCode.ALREADY_EXISTS, `插件重复注册: ${String(name)}`);
    }
    this.gate?.assertAllowed(name, permissions);
    const activation = new PluginActivation(plugin, {
      meta: { ...meta, permissions }, contributions: manifest?.contributions,
    }, binding);
    this.activations.set(name, activation);
    await this.tryStartAll();
  }

  /** 注册服务并唤醒等待者，随后尝试启动新就绪插件。
   * @returns 无返回值。
   */
  public async registerService(name: string, service: unknown): Promise<void> {
    this.container.register(name, service);
    const waiting = this.pending.get(name) ?? [];
    this.pending.delete(name);
    for (const notify of waiting) notify();
    await this.tryStartAll();
  }

  /** 卸载插件：逆序执行清理（无副作用残留）。
   * @returns 无返回值。
   */
  public async uninstall(name: string): Promise<void> {
    const activation = this.activations.get(name);
    if (activation === undefined) {
      return;
    }
    if (this.starting.has(name)) throw new AttestError(ErrorCode.CONFLICT, '插件正在启动');
    if (this.started.has(name) || activation.quarantined) await activation.stop();
    if (this.activations.get(name) === activation) this.release(name);
  }

  /** 清理尚未结束的启动不可被当作未安装，直到宿主确认其终止。 */
  public quarantined(name: string): boolean {
    return this.activations.get(name)?.quarantined === true;
  }

  private withdraw(name: string): void {
    const activation = this.activations.get(name)!;
    this.started.delete(name);
    // RPC 面同步回收（M25：插件贡献的方法随卸载消失，宿主分发不得再命中）。
    for (const [method, owner] of [...this.pluginRpc]) {
      if (owner.plugin === name) this.pluginRpc.delete(method);
    }
    const tools = this.tryGetTools();
    for (const toolName of activation.tools) {
      tools?.unregister?.(toolName);
      activation.tools.delete(toolName);
    }
  }

  private release(name: string): void {
    const activation = this.activations.get(name)!;
    this.withdraw(name);
    activation.release();
    this.activations.delete(name);
  }

  /** 卸载全部插件（宿主停机路径；逆序清理，worker 一并停止）。
   * @returns 无返回值。
   */
  public async disposeAll(): Promise<void> {
    const targets = [...this.activations].reverse();
    this.pending.clear();
    for (const [name, activation] of targets) {
      if (this.started.has(name) || this.starting.has(name)) activation.retire();
    }
    const failures: unknown[] = [];
    for (const [name, activation] of targets) {
      if (this.activations.get(name) !== activation) continue;
      try {
        await this.uninstall(name);
      } catch (error) {
        failures.push(error);
        // 停机失败仍持有租约。若已进入撤回阶段，失败的注销留待下次关闭再试。
        if (this.activations.get(name) !== activation || (!this.started.has(name) && !this.starting.has(name))) continue;
        try {
          this.withdraw(name);
        } catch (cleanupError) {
          failures.push(cleanupError);
        }
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AttestError(ErrorCode.NOT_READY, '插件关闭出现多项错误', { cause: new AggregateError(failures) });
    }
  }

  /** 取出共享工具端口（未注入则 undefined，不影响无工具插件）。 */
  private tryGetTools(): ToolPort | undefined {
    // 阶段2步骤4子项4：内建服务用显式令牌查找，不再走字符串 key 的隐式定位。
    if (!this.container.has(ServiceKeys.tools)) {
      return undefined;
    }
    return this.container.get(ServiceKeys.tools);
  }

  /** 是否已启动。 */
  public isStarted(name: string): boolean {
    return this.started.has(name) && this.activations.get(name)?.accepting === true;
  }

  /** 已注册插件名。 */
  public names(): string[] {
    return [...this.activations.keys()];
  }

  /** 尝试启动所有依赖已就绪且未启动的插件。
   * @returns 无返回值。
   */
  private async tryStartAll(): Promise<void> {
    for (const [name, activation] of [...this.activations]) {
      if (this.activations.get(name) !== activation || this.started.has(name) ||
          this.starting.has(name) || activation.quarantined ||
          activation.meta.inject?.some((key) => !this.container.has(key))) continue;
      this.starting.add(name);
      try {
        await activation.start(
          () => activation.plugin.apply(this.createContext(activation)),
          () => ({
            tools: [...activation.tools],
            rpc: this.rpcMethods().filter((owner) => owner.plugin === name).map((owner) => owner.method),
          }),
        );
        this.started.add(name);
      } catch (error) {
        this.withdraw(name);
        await activation.stop();
        this.release(name);
        throw error;
      } finally {
        this.starting.delete(name);
      }
    }
  }

  /** 构造插件上下文。 */
  private createContext(activation: PluginActivation): PluginApplyContext {
    // 主动读取和订阅通知共用受限视图，回调绝不接收原始工具端口。
    const { meta } = activation;
    const services = new PluginServiceContainer(this.container, ServiceKeys, activation);
    return {
      services,
      onService: (name, handler) => this.onService(name, () => {
        if (this.activations.get(meta.name) === activation && !activation.quarantined) handler(services.get(name));
      }),
      registerService: (name, service) => {
        services.assertWritable(name);
        // 必须接住拒绝：`Container.register` 对重名服务**直接抛错**（fail-closed），而这里若是
        // 火忘式 `void`，插件重复注册就是一条 unhandledRejection —— Node 22 默认**终止进程**。
        // 插件注册失败应记成一条可观测告警，而不是把宿主带走。
        void this.registerService(name, service).catch((error: unknown) => {
          log.warn('plugin.service.registerFailed', {
            plugin: meta.name,
            service: name,
            error: ErrorMessage.of(error),
          });
        });
      },
      // RPC 面（M25 自应用侧收编的能力开放）：前提 = manifest 声明 'rpc.register'（危险权限，
      // 白名单缺省拒绝）；方法名与宿主保留集/其他插件冲突即抛错（插件加载失败，宿主不受影响）。
      registerRpc: (method, handler) => {
        activation.assertContribution('rpc', method);
        if (!(meta.permissions ?? []).includes('rpc.register')) {
          throw new AttestError(ErrorCode.CONFLICT, 
            `插件 "${String(meta.name)}" 调用了 registerRpc("${String(method)}") 但未声明 'rpc.register' 权限`,
          );
        }
        const reserved = this.reservedRpcProvider?.();
        if (reserved?.has(method) === true) {
          throw new AttestError(ErrorCode.CONFLICT, `插件 "${String(meta.name)}" 的 RPC 方法 "${String(method)}" 与宿主内置方法冲突`);
        }
        const existing = this.pluginRpc.get(method);
        if (existing !== undefined) {
          throw new AttestError(ErrorCode.CONFLICT, 
            `插件 "${String(meta.name)}" 的 RPC 方法 "${String(method)}" 已被插件 "${String(existing.plugin)}" 注册`,
          );
        }
        this.pluginRpc.set(method, {
          plugin: meta.name,
          handler: (params) => activation.invoke(() => handler(params)),
        });
      },
    };
  }

  /** 订阅服务就绪：已注册立即回调，否则挂起等待。
   * @returns 无返回值。
   */
  private onService(name: string, handler: () => void): void {
    if (this.container.has(name)) {
      handler();
      return;
    }
    const queue = this.pending.get(name) ?? [];
    this.pending.set(name, [...queue, handler]);
  }
}
