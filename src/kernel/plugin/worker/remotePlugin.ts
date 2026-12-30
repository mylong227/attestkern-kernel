import { join } from 'node:path';
import type { Plugin } from '../../../contracts/ports/plugin/plugin.ts';
import type { PluginApplyContext } from '../../../contracts/ports/plugin/pluginApplyContext.ts';
import type { PluginMeta } from '../../../contracts/ports/plugin/pluginMeta.ts';
import type { PluginPermission } from '../../../contracts/ports/plugin/pluginPermission.ts';
import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolPort } from '../../../contracts/ports/tool/tool/toolPort.ts';
import type { ToolContext } from '../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolParametersSchema } from '../../../contracts/ports/tool/tool/toolParametersSchema.ts';
import type { ToolResult } from '../../../contracts/ports/tool/tool/toolResult.ts';
import { ENV } from '../../../contracts/ports/config/envName.ts';
import { adapterEnvironment } from '../../config/api/adapterEnvironment.ts';
import { ServiceKeys } from '../../../contracts/ports/composition/serviceKeys.ts';
import { PluginWorkerRecovery } from './pluginWorkerRecovery.ts';
import { PluginWorkerCounters } from './pluginWorkerCounters.ts';
import { PluginWorkerSupervisor } from './pluginWorkerSupervisor.ts';
import { WorkerSpawnSpecBuilder } from './workerSpawnSpecBuilder.ts';
import type { RegistrarToolPort } from "./remotePlugin/registrarToolPort.ts";
import { WorkerCapabilityBroker } from './workerCapabilityBroker.ts';

export type { RemotePluginOptions } from "./remotePlugin/remotePluginOptions.ts";
export type { RemotePluginRestartPolicy } from "./remotePlugin/remotePluginRestartPolicy.ts";

import type { RemotePluginOptions } from "./remotePlugin/remotePluginOptions.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/**
 * 远程插件适配器（ADR-0012）：把 Worker 工具桥接进宿主 `ToolPort`。
 *
 * `apply` 启动 Worker；Worker 注册的每个工具都在父进程生成一个转发 handler。插件代码本身
 * 永远在子进程里运行；`effect` 停止 Worker 并回收父进程侧工具。
 */
export class RemotePlugin implements Plugin {
  /** 插件元信息（名称/权限）。 */
  public readonly meta: PluginMeta;

  /** Worker 监督器（apply 后才有值）。 */
  private supervisor: PluginWorkerSupervisor | undefined;
  private shutdown: Promise<void> | undefined;
  /** 父进程工具端口（apply 时取得）。 */
  private toolPort: ToolPort | undefined;
  /** 父进程侧工具名 → Worker 内原始工具名。 */
  private readonly registered = new Map<string, string>();
  private readonly recovery: PluginWorkerRecovery;
  private readonly requireOsSandbox: boolean;
  private readonly spawnSpec = new WorkerSpawnSpecBuilder();
  /**
   * @param options 远程插件配置。
   * @param metrics 由宿主显式传入，独立使用时只记录本实例。
   */
  public constructor(
    private readonly options: RemotePluginOptions,
    private readonly metrics = new PluginWorkerCounters(),
  ) {
    this.requireOsSandbox = options.requireOsSandbox ?? adapterEnvironment.raw(ENV.pluginRequireOsSandbox) !== '0';
    this.meta = Object.freeze({
      name: options.name,
      ...(options.version !== undefined ? { version: options.version } : {}),
      permissions: options.permissions ? Object.freeze([...options.permissions]) as readonly PluginPermission[] : undefined,
    });
    const policy = options.restart === false ? { maxAttempts: 0 } : (options.restart ?? {});
    this.recovery = new PluginWorkerRecovery(
      {
        maxAttempts: policy.maxAttempts ?? 3,
        baseDelayMs: policy.baseDelayMs ?? 250,
        maxDelayMs: policy.maxDelayMs ?? 4_000,
      },
      () => this.supervisor,
      (registration) => this.registerTool(registration),
    );
  }

  /**
   * 启动 Worker 并注册工具。
   * @param context 插件上下文（只取 `port.tools`）。
   * @returns 无返回值；Worker 启动/注册失败时抛错。
   */
  public async apply(context: PluginApplyContext): Promise<void> {
    if (this.supervisor || this.shutdown) throw new AttestError(ErrorCode.CONFLICT, '插件已启动或正在停机');
    // 阶段2步骤4子项4：内建服务用显式令牌查找，不再走字符串 key 的隐式定位。
    this.toolPort = context.services.get(ServiceKeys.tools);
    const sandbox =
      this.options.sandbox ??
      (context.services.has(ServiceKeys.sandbox)
        ? context.services.get(ServiceKeys.sandbox)
        : undefined);
    if (this.requireOsSandbox && sandbox?.wrapArgv === undefined && sandbox?.wrapCommand === undefined) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 
        'SANDBOX_UNAVAILABLE: ' + `远程插件必须配置 OS 沙箱（wrapArgv/wrapCommand）；` +
          `请选择 wsl-bwrap / container 沙箱，或显式设置 ATTESTKERN_PLUGIN_REQUIRE_OS_SANDBOX=0。`,
      );
    }
    this.recovery.begin();
    this.supervisor = new PluginWorkerSupervisor({
      pluginName: this.options.name,
      approvedPermissions: this.meta.permissions ?? [],
      entryPath: this.options.entryPath,
      ...(this.options.version !== undefined ? { pluginVersion: this.options.version } : {}),
      ...(this.options.activationTimeoutMs !== undefined
        ? { activationTimeoutMs: this.options.activationTimeoutMs }
        : {}),
      ...(this.options.callTimeoutMs !== undefined
        ? { callTimeoutMs: this.options.callTimeoutMs }
        : {}),
      ...(this.options.workerEntry !== undefined ? { workerEntry: this.options.workerEntry } : {}),
      broker: new WorkerCapabilityBroker(
        this.options.workspaceRoot ?? process.cwd(),
        this.meta.permissions ?? [],
        join(
          this.options.workspaceRoot ?? process.cwd(),
          '.attestkern',
          'plugin-store',
          this.options.name,
        ),
      ),
      ...(sandbox !== undefined ? { sandbox } : {}),
    }, this.metrics, this.spawnSpec);
    try {
      await this.recovery.start(this.supervisor);
    } catch (error) {
      await this.effect();
      throw error;
    }
  }

  /**
   * 停止 Worker 并回收工具。
   * @returns 无返回值。
   */
  public effect(): Promise<void> {
    this.shutdown ??= this.stopWorker().finally(() => { this.shutdown = undefined; });
    return this.shutdown;
  }

  private async stopWorker(): Promise<void> {
    await this.recovery.beginShutdown();
    await this.supervisor?.stop();
    for (const prefixed of this.registered.keys()) {
      this.toolPort?.unregister?.(prefixed);
    }
    this.registered.clear();
    this.supervisor = undefined;
  }

  /**
   * 把 Worker 注册转换为父进程工具。
   * @param registration Worker 注册参数。
   * @returns 无返回值。
   */
  private registerTool(registration: {
    readonly definition: {
      readonly name: string;
      readonly description: string;
      readonly parameters: unknown;
      readonly deferred?: boolean;
    };
    readonly handler: string;
  }): void {
    const supervisor = this.supervisor;
    const tools = this.toolPort as RegistrarToolPort;
    if (supervisor === undefined || tools === undefined || typeof tools.register !== 'function') {
      throw new AttestError(ErrorCode.NOT_READY, `插件 Worker 尚未就绪（工具端口不支持注册）`);
    }
    const original = registration.definition.name;
    if (!/^[a-z][a-z0-9_-]*$/u.test(original)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'INVALID_TOOL: ' + `工具名不合法: ${String(original)}`);
    }
    // 2026-11-07 审计 P1-53：旧实现 `const prefixed = original`——所谓「前缀」是空操作，
    // 插件工具以裸名进宿主表，注册顺序决定能否抢占 `shell` 等宿主名。现按插件名加前缀。
    const prefixed = `${RemotePlugin.prefixOf(this.options.name)}__${original}`;
    if (this.registered.has(prefixed)) {
      // Worker 重启后会把同一批工具重新注册；同名替换而不是报错（否则退避重启永远卡在重复注册）。
      tools.unregister?.(prefixed);
      this.registered.delete(prefixed);
    }
    const definition: ToolDefinition = {
      name: prefixed,
      description: registration.definition.description,
      parameters: registration.definition.parameters as ToolParametersSchema,
      ...(registration.definition.deferred === true ? { deferred: true } : {}),
    };
    const binding = { supervisor, tool: original };
    tools.register(
      definition,
      async (call: ToolCall, context: ToolContext): Promise<ToolResult> => {
        const result = await this.recovery.invoke(binding, call, context);
        return { ...result, callId: call.id };
      },
    );
    this.registered.set(prefixed, original);
  }

  /**
   * 由插件名派生工具前缀（合法工具名：小写字母开头，仅 `[a-z0-9_-]`）。
   * @param name 插件清单名。
   * @returns 安全前缀（空/非法字符折叠；不以字母开头时补 `plugin`）。
   */
  private static prefixOf(name: string): string {
    const safe = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, '_')
      .replace(/^_+|_+$/gu, '');
    if (safe === '') {
      return 'plugin';
    }
    return /^[a-z]/u.test(safe) ? safe : `plugin_${safe}`;
  }
}
