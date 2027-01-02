import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { StoragePort } from '../../contracts/ports/memory/storage/storagePort.ts';
import type { ModelPort } from '../../contracts/ports/model/model.ts';
import type { EventPort } from '../../contracts/ports/runtime/eventPort.ts';
import { TelemetryInstaller } from './telemetryInstaller.ts';
import type { UserResponder } from '../../contracts/ports/runtime/userResponder/userResponder.ts';
import { SilentEventPort } from '../adapters/event/silentEventPort.ts';
import { McpHttpAssembly } from '../../protocols/mcpBridge/mcpHttpAssembly.ts';
import { McpServersBridge } from '../../protocols/mcpBridge/mcpServersBridge.ts';
import { MockModel } from '../adapters/model/mockModel.ts';
import { MemoryStorage } from '../adapters/storage/memoryStorage.ts';
import { sessionStorageInstaller } from '../adapters/storage/install/session.ts';
import { AttestHome } from '../util/attestHome.ts';
import { TaskSetup } from './taskSetup.ts';
import { JsonlRuntimeTelemetry } from '../governance/telemetry/jsonlRuntimeTelemetry.ts';
import { Runtime } from '../composition/runtime.ts';
import { KernelEnv } from '../config/kernelEnv.ts';
import { AttestConfigInput } from './attestConfigInput.ts';
import { ConfigSnapshotComposer } from '../composition/configSnapshotComposer.ts';
import { runtimeConfigInstaller } from '../config/runtimeConfigInstaller.ts';
import { configBuilder } from '../config/configBuilder.ts';
import { ConfigSections } from '../../contracts/ports/config/configSections.ts';
import { Agent } from '../composition/agent.ts';
import { TaskError } from './taskError.ts';
import { log } from '../util/logger.ts';
import { WorkbenchHub } from '../workbench/workbenchHub.ts';
import { WorkbenchServer } from '../workbench/workbenchServer.ts';
import { ModelShortcutResolver } from './modelShortcut/modelShortcutResolver.ts';
import type { StartedResources } from "./attestKernelAssembler/startedResources.ts";
import { ReceiptObservingEventPort } from './attestKernelEventPorts/receiptObservingEventPort.ts';
import { TeeEventPort } from './attestKernelEventPorts/teeEventPort.ts';
import { ReceiptAssembler } from './attestKernelReceipts/receiptAssembler.ts';
import type { AttestKernelInput } from './attestKernelTypes/attestKernelInput.ts';
import type { AttestKernelMcpHandle } from './attestKernelTypes/attestKernelMcpHandle.ts';
import type { AttestKernelMcpServeHandle } from './attestKernelTypes/attestKernelMcpServeHandle.ts';
import type { AttestKernelMcpServeOptions } from './attestKernelTypes/attestKernelMcpServeOptions.ts';
import type { AttestKernelParts } from './attestKernelTypes/attestKernelParts.ts';
import type { AttestKernelWorkbenchHandle } from './attestKernelTypes/attestKernelWorkbenchHandle.ts';
import type { AttestKernelWorkbenchOptions } from './attestKernelTypes/attestKernelWorkbenchOptions.ts';
import type { AttestRuntime } from '../../contracts/ports/composition/attestRuntime.ts';

import type { WorkbenchStartInput } from "./attestKernelAssembler/workbenchStartInput.ts";

import type { McpClientStartInput } from "./attestKernelAssembler/mcpClientStartInput.ts";

import type { McpServeStartInput } from "./attestKernelAssembler/mcpServeStartInput.ts";

/**
 * AttestKernel 装配器：只负责「把可选能力按 fail-closed 顺序装起来」，不持有句柄状态。
 *
 * 用构造回调注入 `AttestKernel` 的构造：装配器不 import 句柄类，避免「句柄 → 装配器 → 句柄」
 * 的运行时环；`AttestKernel.create` 传入 `(parts) => new AttestKernel(parts)` 即可。
 */
export class AttestKernelAssembler {
  private readonly telemetry = new TelemetryInstaller(
    options => new JsonlRuntimeTelemetry(options),
    kind => log.warn('telemetry.invalid_ignored', { kind }),
  );

  public constructor(
    private readonly listSessions: (location: string) => Promise<readonly string[]>,
    private readonly cwd: () => string,
    private readonly receipts: ReceiptAssembler = new ReceiptAssembler(),
  ) {}

  /**
   * 一次调用装配内核的全部宿主侧能力。
   * @param input 见 {@link AttestKernelInput}。
   * @param construct 句柄构造回调（由 `AttestKernel.create` 提供）。
   * @returns 已就绪的内核句柄。
   */
  public async assemble<T>(
    input: AttestKernelInput | TaskSetup,
    construct: (parts: AttestKernelParts) => T,
  ): Promise<T> {
    const env = KernelEnv.capture();
    return KernelEnv.withSnapshot(env, () => input instanceof TaskSetup
      ? this.assembleTasks(input, construct) : this.assembleCaptured(input, construct));
  }

  private async assembleTasks<T>(setup: TaskSetup, construct: (parts: AttestKernelParts) => T): Promise<T> {
    const { input, storage, tenantId, requireAudit } = setup;
    let owned: StoragePort | undefined;
    const open = (workspaceRoot: string): StoragePort | undefined => {
      if (storage !== 'jsonl' && storage !== 'sqlite') return undefined;
      owned = sessionStorageInstaller.forWorkspace(storage, AttestHome.sessionsDir(undefined, KernelEnv.current()), { workspaceRoot, tenantId });
      return owned;
    };
    try {
      return await this.assembleCaptured(input, parts =>
        construct({ ...parts, requireAudit, closeStorage: owned?.close?.bind(owned) }), { setup, open });
    } catch (error) {
      try {
        owned?.close?.();
      } catch {
        log.warn('sdk.storage.cleanup_failed', { storage });
      }
      throw error;
    }
  }

  /** 首次异步操作前固定配置。非法配置不会创建回执、工作台或遥测资源。 */
  private prepare(input: AttestKernelInput, open?: (root: string) => StoragePort | undefined) {
    const { configPart, maxSteps, sources } = new AttestConfigInput().resolve(input, KernelEnv.current());
    const workspaceRoot = resolve(
      input.workspaceRoot ?? configPart.workspaceRoot ?? this.cwd(),
    );
    // M115：`model` 接受字符串快捷（'厂商id' / '厂商id:模型名'）——经 ModelShortcutResolver
    // 复用预设数据与适配器注册表单一真源解析；`providerPresets` 覆盖与 `attestkern.json` 同形。
    const rawModel = input.model ?? configPart.model;
    const shortcut = typeof rawModel === 'string'
      ? ModelShortcutResolver.targetOf(rawModel, configPart.providerPresets)
      : undefined;
    const injected = typeof rawModel === 'string' ? undefined : rawModel;
    const model = shortcut !== undefined ? ModelShortcutResolver.portOf(shortcut) : (injected ?? this.defaultModel());
    const storage = input.storage ?? configPart.storage ?? open?.(workspaceRoot) ?? new MemoryStorage();
    const snapshot = ConfigSnapshotComposer.compose({
      ...configPart, workspaceRoot, maxSteps, model, storage,
      // P0 AAT：一次接入缺省开启执行前审计决策记录；显式 `auditRecords:false` 可关。
      auditRecords: configPart.auditRecords ?? true,
      // P0 CTA：一次接入缺省 shadow（先攒误报证据，不改变行为）；显式 off/enforce 可覆盖。
      ctaMode: configPart.ctaMode ?? 'shadow',
      // 效果日志：一次接入缺省开（崩溃恢复对账）；显式 false 关。
      effectJournal: configPart.effectJournal ?? true,
    }, KernelEnv.current(), input.minimumIsolation);
    // 只读取已校验的路由，避免缺少 entries 时告警先于配置错误抛出。
    if (rawModel !== undefined && snapshot.legacy.modelRouter !== undefined) {
      this.warnRouterOverridesModel(snapshot.legacy.modelRouter);
    }
    const installTelemetry = this.telemetry.prepare(input.telemetry, workspaceRoot, snapshot.legacy.runtimeTelemetry);
    return { snapshot, maxSteps, sources, workspaceRoot, storage, model, shortcut, installTelemetry };
  }

  private async loadPlugins(pluginStack: AttestKernelParts['config']['pluginStack']): Promise<void> {
    if (pluginStack === undefined) return;
    try {
      const loaded = await pluginStack.loadInstalled();
      if (loaded.length > 0) log.info('embed.plugins.loaded', { plugins: loaded });
    } catch (error) {
      // 半初始化插件必须先回收，外层仍负责释放 runtime。
      await pluginStack.disposeAll().catch(() => undefined);
      throw error;
    }
  }

  private async assembleCaptured<T>(
    input: AttestKernelInput,
    construct: (parts: AttestKernelParts) => T,
    taskInput?: { readonly setup: TaskSetup; readonly open: (root: string) => StoragePort | undefined },
  ): Promise<T> {
    const { snapshot, maxSteps, sources, workspaceRoot, storage, model, shortcut, installTelemetry } = this.prepare(input, taskInput?.open);
    const task = taskInput?.setup;
    const configPart = snapshot.legacy;
    // EX-01：已配置模型的能力矩阵行，只读矩阵与部署方声明，不触发探测；路由覆盖快捷串时按路由条目投影。
    const modelCapabilities = configBuilder.modelCapabilities(
      configPart.modelRouter,
      shortcut === undefined
        ? undefined
        : { adapter: shortcut.preset.adapter, provider: shortcut.preset.id, model: shortcut.modelId },
      configPart.providerPresets,
    );

    // ---- 回执链（先建：事件观察者要挂它） ----
    const receiptOptions = ReceiptAssembler.resolveOptions(input.receipts);
    const receipts =
      receiptOptions === undefined
        ? undefined
        : await this.receipts.build(receiptOptions, workspaceRoot);

    // 工作台 hub 先建（配置的 events/userResponder 指向它）；缺省关闭，显式 true/选项对象才启动。
    const workbenchEnabled = input.workbench === true || typeof input.workbench === 'object';
    const workbenchOptions: AttestKernelWorkbenchOptions =
      typeof input.workbench === 'object' ? input.workbench : {};
    const hub = workbenchEnabled ? new WorkbenchHub() : undefined;

    // 事件出口：显式 events + hub 双写；回执观察者包最外层（只观察，不改变消费者语义）。
    const fanout = this.buildFanout(configPart.events, hub);
    const observedEvents =
      receipts === undefined
        ? fanout
        : new ReceiptObservingEventPort(fanout, receipts.recorder);

    const userResponder: UserResponder | undefined = configPart.userResponder ?? hub;
    const telemetry = installTelemetry();

    const config = runtimeConfigInstaller.assemble(snapshot, {
      events: observedEvents,
      ...(userResponder === undefined ? {} : { userResponder }),
      // 显式 undefined 也要写回，确保 telemetry:false 覆盖 config.runtimeTelemetry。
      runtimeTelemetry: telemetry,
    });
    const runtime = await Runtime.createRuntime(config);

    // 2026-12-12 CR4：runtime 建好之后的任何一步失败都必须 dispose 它。此前失败路径只回收
    // 自己那一步（插件/工作台/MCP），`runtime.dispose` 从未被调用：`networkEgress=blocked|proxy`
    // 时出口代理会永久占住端口，`guard` 模式下 `globalThis.fetch` 的守卫留在进程里，
    // 宿主**同一进程重试 create** 会直接报 CONFIG_ERROR「已有 guard 运行时」——启动失败从可恢复
    // 变成永久。dispose 自身失败不遮蔽原始错误（保留第一现场）。
    // 2026-12-12 CR5（回归）：`new Agent(runtime)` 也在 try 内——Agent 构造会解析 interjection
    // 词表（非法配置抛 INVALID_ARGUMENT）并在 try 之外时让同一个「永久化」失败形态重现。
    try {
      // 任务入口把回合异常与本轮已保存的事实绑定为 TaskError；旧宿主保留原始异常。
      const agent = new Agent(runtime, undefined, task
        ? { turnFailure: (cause, partial) => new TaskError(cause, partial.sessionId, partial) }
        : {});
      await this.loadPlugins(config.pluginStack);
      // ---- 宿主服务器（listen 失败即整体失败：不返回「看起来有 UI」的半成品） ----
      const pluginStack = config.pluginStack;
      const { workbench, mcp, mcpServe } = await this.startHosting({
        runtime,
        sessionView: id => agent.sessionView(id),
        workspaceRoot,
        storage,
        hub,
        workbenchOptions,
        pluginStack,
        mcp: input.mcp,
        mcpServe: input.mcpServe,
      });

      // 只允许输出已验证的标量及其来源，禁止序列化端口、环境或原始配置。
      log.info('config.resolved', {
        sources: task ? {
          ...sources, storage: task.storage !== undefined || input.storage !== undefined ? 'host' : 'default',
          approvals: input.approvals === undefined ? 'default' : 'host',
          workspaceRoot: task.input.workspaceRoot === undefined ? 'default' : 'host',
        } : sources,
        effective: {
          ...(task && { storage: task.storage ?? (input.storage ? 'external' : 'memory'), requireAudit: task.requireAudit }),
          maxSteps, ctaMode: config.ctaMode, auditRecords: config.auditRecords,
          effectJournal: config.effectJournal, intentPolicy: runtime.intentPolicyMode,
        },
      });
      return construct({
        workspaceRoot,
        config,
        runtime,
        agent,
        model,
        ...(modelCapabilities.length === 0 ? {} : { modelCapabilities }),
        storage,
        events: observedEvents,
        ...(workbench === undefined ? {} : { workbench }),
        ...(mcp === undefined ? {} : { mcp }),
        ...(mcpServe === undefined ? {} : { mcpServe }),
        ...(receipts === undefined
          ? {}
          : {
              receipts: receipts.handle,
              ...(receipts.certificatesDir === undefined
                ? {}
                : { certificatesDir: receipts.certificatesDir }),
              ...(receipts.signer === undefined ? {} : { certificateSigner: receipts.signer }),
            }),
        ...(telemetry === undefined ? {} : { telemetry }),
      });
    } catch (error) {
      await runtime.dispose?.().catch(() => undefined);
      throw error;
    }
  }

  /**
   * 依次启动三类宿主面：工作台 → MCP 客户端 → MCP serve。
   *
   * 顺序即回收顺序的反向：后启动者失败时由各自 `release` 先回收前序资源；
   * 本方法不吞错（listen/鉴权失败原样上抛，由 `assemble` 统一 dispose runtime）。
   * @param input 运行时句柄与各面选项。
   * @returns 已启动的宿主面（未启用者为 undefined）。
   */
  private async startHosting(input: {
    readonly runtime: AttestRuntime;
    readonly sessionView: WorkbenchStartInput['sessionView'];
    readonly workspaceRoot: string;
    readonly storage: StoragePort;
    readonly hub: WorkbenchHub | undefined;
    readonly workbenchOptions: AttestKernelWorkbenchOptions;
    readonly pluginStack: AttestKernelParts['config']['pluginStack'];
    readonly mcp: AttestKernelInput['mcp'];
    readonly mcpServe: AttestKernelInput['mcpServe'];
  }): Promise<{
    readonly workbench: AttestKernelWorkbenchHandle | undefined;
    readonly mcp: AttestKernelMcpHandle | undefined;
    readonly mcpServe: AttestKernelMcpServeHandle | undefined;
  }> {
    const workbench = await this.startWorkbench({
      sessionView: input.sessionView,
      storage: input.storage,
      hub: input.hub,
      options: input.workbenchOptions,
      pluginStack: input.pluginStack,
    });
    const mcp = await this.startMcpClient({
      runtime: input.runtime,
      options: input.mcp,
      release: { workbench, pluginStack: input.pluginStack },
    });
    const mcpServe = await this.publishMcpServe({
      runtime: input.runtime,
      workspaceRoot: input.workspaceRoot,
      mcpServe: input.mcpServe,
      release: { mcp, workbench, pluginStack: input.pluginStack },
    });
    return { workbench, mcp, mcpServe };
  }

  /**
   * 告警「modelRouter 覆盖显式 model」（装配期事实，放本层避免与缺省 MockModel 告警双响）。
   * @param router 路由配置。
   * @returns 无返回值。
   */
  private warnRouterOverridesModel(router: {
    readonly strategy: string;
    readonly entries: readonly unknown[];
  }): void {
    log.warn('attestKernelAssembler.modelRouter_overrides_model', {
      strategy: router.strategy,
      entries: router.entries.length,
      note: 'modelRouter 已接入装配：显式 model 被路由覆盖（按策略在 entries 间选择）',
    });
  }

  /**
   * 启动工作台服务器（未启用时直接返回 undefined，不占用端口）。
   *
   * listen 失败即整体失败：先关自身端口、再回收已装插件，随后原样抛出。
   * @param input 存储 / hub / 工作台选项 / 失败时回收的插件栈。
   * @returns 工作台句柄；未启用工作台时为 undefined。
   * @throws listen 失败（端口占用、非回环无令牌等）原样抛出。
   */
  private async startWorkbench(
    input: WorkbenchStartInput,
  ): Promise<AttestKernelWorkbenchHandle | undefined> {
    if (input.hub === undefined) return undefined;
    const hub = input.hub;
    const options = input.options;
    // R4/p08-4：姿态以**生效令牌**为准（显式 option > ATTESTKERN_SERVE_TOKEN > 无）。
    // 旧实现只判 `options.token`：env-only 部署会同时得到「无令牌」的假告警与
    // `workbenchToken: false` 的假审计（生效的鉴权被报成没生效）。
    const effectiveToken = WorkbenchServer.effectiveTokenOf(options.token);
    if (effectiveToken.source === 'none') {
      // 缺省无令牌：仅靠回环 Origin/Host 两道防线。姿态必须可观测，不能让人以为已鉴权。
      log.warn('workbench.no_token', {
        host: options.host ?? '127.0.0.1',
        note: '工作台未配置 Bearer 令牌：任何本机网页（任意回环端口）都可能读到会话事件，请在生产/多用户环境显式配 token',
      });
    }
    const server = WorkbenchServer.create({
      storage: input.storage,
      sessionView: input.sessionView,
      hub,
      http: {
        host: options.host ?? '127.0.0.1',
        port: options.port ?? 0,
        ...(options.token === undefined ? {} : { token: options.token }),
      },
      ...(options.corsOrigin === undefined ? {} : { corsOrigin: options.corsOrigin }),
      ...(options.authorizeSession === undefined ? {} : { authorizeSession: options.authorizeSession }),
      ...(options.discoverSessions === undefined
        ? { discoverSessions: () => this.discoverStoredSessions(input.storage) }
        : { discoverSessions: options.discoverSessions }),
    });
    try {
      const address = await server.listen();
      return {
        server,
        hub,
        host: address.host,
        port: address.port,
        url: address.url,
        // 句柄记录**生效**令牌（env 回落也算），否则 capabilities() 会把已生效的鉴权报成没有。
        token: effectiveToken.source === 'none' ? undefined : effectiveToken.token,
        tokenSource: effectiveToken.source,
      };
    } catch (error) {
      await server.close().catch(() => undefined);
      await this.releaseStarted({ pluginStack: input.pluginStack });
      throw error;
    }
  }

  /**
   * 启动 MCP 客户端桥（未配置服务器 = 零连接，不构造连接器）。
   *
   * 桥启动失败：先关工作台端口、再回收插件 worker，随后原样抛出。
   * @param input 运行时 / 客户端选项 / 失败时回收的已获资源。
   * @returns MCP 客户端句柄；未配置服务器时为 undefined。
   * @throws 桥启动失败（工具面不可注册等）原样抛出。
   */
  private async startMcpClient(
    input: McpClientStartInput,
  ): Promise<AttestKernelMcpHandle | undefined> {
    const options = input.options ?? {};
    try {
      const bridge = await McpServersBridge.startFromRuntime(input.runtime, {
        ...(options.connector === undefined ? {} : { connector: options.connector }),
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        ...(options.allowedServers === undefined
          ? {}
          : { allowedServers: options.allowedServers }),
      });
      return bridge === undefined ? undefined : { bridge, tools: bridge.tools() };
    } catch (error) {
      await this.releaseStarted(input.release);
      throw error;
    }
  }

  /**
   * 发布 MCP 服务端（缺省关；开启后外部客户端可调本内核，与本地同一道门禁）。
   *
   * listen 失败：先断 MCP 客户端、再关工作台端口、回收插件，随后原样抛出。
   *
   * R4/p03-4：外部客户端的工具执行经 `McpHttpAssembly` 的观察者接进 runtime 的事件端口与
   * 审计链（`auditRecords` 缺省开）——「会话事件流无 tool_call/tool_result、审计链无 decision」
   * 的侧门在 HTTP serve 路径上关闭。
   * @param input 运行时 / 工作区根 / 发布选项 / 失败时回收的已获资源。
   * @returns 发布句柄；未开启时为 undefined。
   * @throws listen 失败（非回环无令牌等）原样抛出。
   */
  private async publishMcpServe(
    input: McpServeStartInput,
  ): Promise<AttestKernelMcpServeHandle | undefined> {
    const requested = input.mcpServe;
    if (requested !== true && typeof requested !== 'object') return undefined;
    const options: AttestKernelMcpServeOptions =
      typeof requested === 'object' ? requested : {};
    const path = options.path ?? '/mcp';
    const platform = ConfigSections.of(input.runtime.config, 'platform');
    const server = McpHttpAssembly.create(input.runtime, {
      workspaceRoot: input.workspaceRoot,
      resources: options.resources,
      prompts: options.prompts,
      completions: options.completions,
      inputRequired: options.inputRequired,
      toolContent: options.toolContent,
      http: {
        host: options.host ?? '127.0.0.1',
        port: options.port ?? 0,
        path,
        ...(options.authorize === undefined ? {} : { authorize: options.authorize }),
        ...(options.token === undefined ? {} : { token: options.token }),
        ...(options.corsOrigin === undefined ? {} : { corsOrigin: options.corsOrigin }),
        ...(options.bodyLimitBytes === undefined
          ? {}
          : { bodyLimitBytes: options.bodyLimitBytes }),
        ...(options.readTimeoutMs === undefined
          ? {}
          : { readTimeoutMs: options.readTimeoutMs }),
        // 2026-12-12 CR5：连接上限按「配置 > env > 数据默认」解析（不传则退回 defaults）。
        limits: platform.limits,
      },
      skills: platform.skillRegistry,
      ...(platform.mcpTasks !== undefined
        ? { tasks: platform.mcpTasks }
        : {}),
      ...(platform.mcpCta !== undefined
        ? { cta: platform.mcpCta }
        : {}),
    });
    try {
      const address = await server.listen();
      return {
        server,
        host: address.host,
        port: address.port,
        url: `http://${address.host}:${String(address.port)}${path}`,
      };
    } catch (error) {
      await this.releaseStarted(input.release);
      throw error;
    }
  }

  /**
   * 启动失败的统一回收：先断 MCP 客户端，再关工作台端口，最后回收插件 worker（与启动顺序相反）。
   *
   * 各步错误吞掉，不掩盖原始启动错误；调用方随后原样 rethrow。
   * @param resources 已获得的资源（未获得的传 undefined）。
   * @returns 回收完成。
   */
  private async releaseStarted(resources: StartedResources): Promise<void> {
    resources.mcp?.bridge.close();
    await resources.workbench?.server.close().catch(() => undefined);
    await resources.pluginStack?.disposeAll().catch(() => undefined);
  }

  /**
   * 缺省模型：显式说明这是演示适配器（不静默假装能连真实厂商）。
   * @returns MockModel。
   */
  private defaultModel(): ModelPort {
    log.warn('embed.model.default_mock', {
      note: `未注入 model：使用 MockModel（零凭据演示）。真实接入请传 ModelPort（如 OpenAiCompatibleModel / AnthropicModel）。`,
    });
    return new MockModel();
  }

  /**
   * 缺省历史会话发现：优先问存储后端，文件型回退扫目录。
   * @param storage 当前存储端口。
   * @returns 会话 id 列表（排序稳定）；失败/无位置时为空。
   */
  private async discoverStoredSessions(
    storage: StoragePort,
  ): Promise<readonly string[]> {
    if (typeof storage.listSessions === 'function') {
      try {
        return await storage.listSessions();
      } catch {
        return [];
      }
    }
    const location = storage.location;
    if (typeof location !== 'string' || location === '') return [];
    try {
      const names = await this.listSessions(location);
      return names
        .filter((name) => name.endsWith('.jsonl'))
        .map((name) => name.slice(0, -'.jsonl'.length))
        .sort();
    } catch {
      return [];
    }
  }

  /**
   * 事件扇出：显式端口与工作台 hub 都收到同一条事件。
   * @param explicit 调用方注入的事件端口。
   * @param hub 工作台 hub（未启用工作台时为 undefined）。
   * @returns 事件端口。
   */
  private buildFanout(
    explicit: EventPort | undefined,
    hub: WorkbenchHub | undefined,
  ): EventPort {
    if (hub === undefined) {
      return explicit ?? new SilentEventPort();
    }
    if (explicit === undefined || explicit === hub) {
      return hub;
    }
    return new TeeEventPort([explicit, hub]);
  }
}

export const attestKernelAssembler = new AttestKernelAssembler(readdir, () => process.cwd());
