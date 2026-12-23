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
  private readonly plugins = new Map<string, Plugin>();
  private readonly started = new Set<string>();
  private readonly starting = new Set<string>();
  private readonly pending = new Map<string, (() => void)[]>();
  /** 记录每个插件 apply 期间注册的工具名（用于卸载时精准回收，避免孤儿工具残留）。 */
  private readonly pluginTools = new Map<string, Set<string>>();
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

  /** 注册插件；先过权限门禁，依赖就绪则立即启动（await 等待启动完成）。
   * @returns 无返回值。
   */
  public async register(plugin: Plugin): Promise<void> {
    if (this.plugins.has(plugin.meta.name)) {
      throw new AttestError(ErrorCode.ALREADY_EXISTS, `插件重复注册: ${String(plugin.meta.name)}`);
    }
    this.gate?.assertAllowed(plugin.meta.name, plugin.meta.permissions);
    this.plugins.set(plugin.meta.name, plugin);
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
    const plugin = this.plugins.get(name);
    if (plugin === undefined) {
      return;
    }
    if (this.started.has(name) && plugin.effect !== undefined) {
      await plugin.effect();
    }
    // 精准回收该插件注册的工具（registry 不自动回收，须显式 unregister）。
    const owned = this.pluginTools.get(name);
    if (owned !== undefined) {
      const tools = this.tryGetTools();
      if (tools !== undefined) {
        for (const toolName of owned) {
          tools.unregister?.(toolName);
        }
      }
      this.pluginTools.delete(name);
    }
    // RPC 面同步回收（M25：插件贡献的方法随卸载消失，宿主分发不得再命中）。
    for (const [method, owner] of [...this.pluginRpc]) {
      if (owner.plugin === name) this.pluginRpc.delete(method);
    }
    this.started.delete(name);
    this.plugins.delete(name);
  }

  /** 卸载全部插件（宿主停机路径；逆序清理，worker 一并停止）。
   * @returns 无返回值。
   */
  public async disposeAll(): Promise<void> {
    for (const name of [...this.plugins.keys()].reverse()) {
      await this.uninstall(name);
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
    return this.started.has(name);
  }

  /** 已注册插件名。 */
  public names(): string[] {
    return [...this.plugins.keys()];
  }

  /** 尝试启动所有依赖已就绪且未启动的插件。
   * @returns 无返回值。
   */
  private async tryStartAll(): Promise<void> {
    for (const plugin of [...this.plugins.values()]) {
      if (!this.started.has(plugin.meta.name) && this.dependenciesReady(plugin)) {
        try {
          await this.start(plugin);
        } catch (error) {
          // M25 实测：启动失败的插件若留在注册表，会毒化后续每一次 tryStartAll——
          // 后续注册任意插件都会重放这条旧错误。fail-closed 收敛为「移除 + 抛出」。
          this.plugins.delete(plugin.meta.name);
          throw error;
        }
      }
    }
  }

  /** 依赖服务是否全部就绪。 */
  private dependenciesReady(plugin: Plugin): boolean {
    for (const dependency of plugin.meta.inject ?? []) {
      if (!this.container.has(dependency)) {
        return false;
      }
    }
    return true;
  }

  /** 启动插件（幂等 + 防重入）。
   * @returns 无返回值。
   */
  private async start(plugin: Plugin): Promise<void> {
    if (this.started.has(plugin.meta.name) || this.starting.has(plugin.meta.name)) {
      return;
    }
    this.starting.add(plugin.meta.name);
    const tools = this.tryGetTools();
    const hasTools =
      tools !== undefined && typeof (tools as { list?: unknown }).list === 'function';
    const before = hasTools ? (tools as ToolPort).list().map((d) => d.name) : [];
    try {
      await plugin.apply(this.createContext(plugin));
      // 计算本插件 apply 期间新增的工具名（快照增量），供卸载精准回收。
      const after = hasTools ? (tools as ToolPort).list().map((d) => d.name) : [];
      const owned = new Set(after.filter((name) => !before.includes(name)));
      this.pluginTools.set(plugin.meta.name, owned);
      this.started.add(plugin.meta.name);
    } catch (error) {
      // 2026-11-07 审计 P1-54：apply 失败时已注册的工具不能成孤儿——按增量回收后再抛。
      if (hasTools) {
        const after = (tools as ToolPort).list().map((d) => d.name);
        for (const name of after) {
          if (before.includes(name)) continue;
          (tools as ToolPort).unregister?.(name);
        }
      }
      // 2026-11-10 审计：RPC 登记同样按归属回收，否则方法名被已卸载插件永久占用
      // （修复后的同名插件再注册仍抛「已由已卸载插件注册」）。
      for (const [method, entry] of [...this.pluginRpc]) {
        if (entry.plugin === plugin.meta.name) this.pluginRpc.delete(method);
      }
      throw error;
    } finally {
      this.starting.delete(plugin.meta.name);
    }
  }

  /** 构造插件上下文。 */
  private createContext(plugin: Plugin): PluginApplyContext {
    // 主动读取和订阅通知共用受限视图，回调绝不接收原始工具端口。
    const services = new PluginServiceContainer(this.container, ServiceKeys);
    return {
      services,
      onService: (name, handler) => this.onService(name, () => handler(services.get(name))),
      registerService: (name, service) => {
        services.assertWritable(name);
        // 必须接住拒绝：`Container.register` 对重名服务**直接抛错**（fail-closed），而这里若是
        // 火忘式 `void`，插件重复注册就是一条 unhandledRejection —— Node 22 默认**终止进程**。
        // 插件注册失败应记成一条可观测告警，而不是把宿主带走。
        void this.registerService(name, service).catch((error: unknown) => {
          log.warn('plugin.service.registerFailed', {
            plugin: plugin.meta.name,
            service: name,
            error: ErrorMessage.of(error),
          });
        });
      },
      // RPC 面（M25 自应用侧收编的能力开放）：前提 = manifest 声明 'rpc.register'（危险权限，
      // 白名单缺省拒绝）；方法名与宿主保留集/其他插件冲突即抛错（插件加载失败，宿主不受影响）。
      registerRpc: (method, handler) => {
        if (!(plugin.meta.permissions ?? []).includes('rpc.register')) {
          throw new AttestError(ErrorCode.CONFLICT, 
            `插件 "${String(plugin.meta.name)}" 调用了 registerRpc("${String(method)}") 但未声明 'rpc.register' 权限`,
          );
        }
        const reserved = this.reservedRpcProvider?.();
        if (reserved?.has(method) === true) {
          throw new AttestError(ErrorCode.CONFLICT, `插件 "${String(plugin.meta.name)}" 的 RPC 方法 "${String(method)}" 与宿主内置方法冲突`);
        }
        const existing = this.pluginRpc.get(method);
        if (existing !== undefined) {
          throw new AttestError(ErrorCode.CONFLICT, 
            `插件 "${String(plugin.meta.name)}" 的 RPC 方法 "${String(method)}" 已被插件 "${String(existing.plugin)}" 注册`,
          );
        }
        this.pluginRpc.set(method, { plugin: plugin.meta.name, handler });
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
