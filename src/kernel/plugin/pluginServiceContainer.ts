import type { PluginActivation } from './pluginActivation.ts';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { ContainerPort } from '../../contracts/ports/runtime/containerPort.ts';
import type { ServiceKeyLike } from '../../contracts/ports/runtime/serviceKeyLike.ts';
import type { ToolDefinition } from '../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../contracts/ports/tool/tool/toolPort.ts';
import type { ToolHandler } from '../../contracts/ports/tool/toolHandler.ts';
import type { RegistrarToolPort } from "./pluginServiceContainer/registrarToolPort.ts";

/**
 * 插件专用服务容器（2026-10-21）。
 *
 * 为什么需要：插件 apply 里拿到的是完整宿主容器，`services.get('port.tools').execute(...)`
 * 会**直接执行**工具，绕过 ToolGate 的审批/沙箱/监督内核——一个声明了无害权限的插件即可
 * 借道执行 `shell`/`write_file`。这里把工具端口降级为「只能注册/列举」的视图：
 * 插件仍能注册自己的工具（正常用法），但不能替 Agent 执行工具。
 */
export class PluginServiceContainer implements ContainerPort {
  /** 注册-只读工具视图（懒建；底层端口可能尚未注册）。 */
  private toolView: ToolPort | undefined;

  public constructor(
    private readonly inner: ContainerPort,
    private readonly host: {
      readonly tools: ServiceKeyLike<ToolPort>;
      readonly sandbox: ServiceKeyLike<unknown>;
    },
    private readonly activation?: PluginActivation,
  ) {}

  /** 插件可发布自己的服务，禁止抢注尚未就绪的宿主端口。 */
  public assertWritable(name: string): void {
    this.activation?.assertRegistering();
    if (this.activation?.binding) {
      throw new AttestError(ErrorCode.PERMISSION_DENIED, '受管插件未声明可回收的服务注册权限');
    }
    if (name === this.host.tools.name || name === this.host.sandbox.name) {
      throw new AttestError(ErrorCode.CONFLICT, `插件不得注册或替换宿主端口 ${name}`);
    }
  }

  /**
   * 注册服务（委托真实容器）。
   * @param key 服务令牌或字符串键。
   * @param instance 服务实例。
   * @returns 无返回值。
   */
  public register(key: ServiceKeyLike<unknown> | string, instance: unknown): void {
    const name = typeof key === 'string' ? key : key.name;
    this.assertWritable(name);
    this.inner.register(name, instance);
  }

  /**
   * 覆盖服务（委托真实容器）。
   * @param key 服务令牌或字符串键。
   * @param instance 服务实例。
   * @returns 无返回值。
   */
  public overwrite(key: ServiceKeyLike<unknown> | string, instance: unknown): void {
    const name = typeof key === 'string' ? key : key.name;
    this.assertWritable(name);
    this.inner.overwrite(name, instance);
  }

  /**
   * 服务是否存在。
   * @param key 服务令牌或字符串键。
   * @returns 已注册时为 true。
   */
  public has(key: ServiceKeyLike<unknown> | string): boolean {
    return this.inner.has(key);
  }

  /**
   * 取服务；`port.tools` 返回注册-只读视图，其余原样。
   * @param key 服务令牌或字符串键。
   * @returns 服务实例（工具端口已被降级）。
   */
  public get<T>(key: ServiceKeyLike<T> | string): T {
    const name = typeof key === 'string' ? key : key.name;
    if (name !== this.host.tools.name) {
      return this.inner.get<T>(name);
    }
    this.toolView ??= this.registerOnlyView(this.inner.get(this.host.tools));
    return this.toolView as T;
  }

  /**
   * 构造注册-只读工具视图。
   * @param tools 真实工具端口。
   * @returns 只暴露 list/register/unregister/listDirect 的视图；execute 恒拒绝。
   */
  private registerOnlyView(tools: ToolPort): ToolPort {
    const registrar = tools as RegistrarToolPort;
    return {
      name: tools.name,
      list: () => tools.list(),
      execute: () =>
        Promise.reject(
          new AttestError(ErrorCode.CONFLICT, '插件不得直接执行工具（会绕过审批/沙箱）；请注册工具由 Agent 调用'),
        ),
      ...(registrar.unregister !== undefined
        ? { unregister: (name: string) => this.activation === undefined
            ? registrar.unregister?.(name) ?? false
            : this.activation.unregisterTool(registrar, name) }
        : {}),
      ...(registrar.listDirect !== undefined
        ? { listDirect: () => registrar.listDirect?.() ?? tools.list() }
        : {}),
      ...(registrar.register !== undefined
        ? {
            register: (definition: ToolDefinition, handler: ToolHandler) =>
              this.activation === undefined
                ? registrar.register?.(definition, handler)
                : this.activation.registerTool(registrar, definition, handler),
          }
        : {}),
      ...(registrar.markDeferred !== undefined
        ? { markDeferred: (names: readonly string[]) => {
            this.activation?.assertRegistering();
            registrar.markDeferred?.(this.activation ? names.filter((name) => this.activation!.tools.has(name)) : names);
          } }
        : {}),
    } as unknown as ToolPort;
  }
}
