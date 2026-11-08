import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { EventPort } from '../../contracts/ports/runtime/eventPort.ts';
import type { StoragePort } from '../../contracts/ports/memory/storage.ts';
import type { ModelPort } from '../../contracts/ports/model/model.ts';
import type { UserResponder } from '../../contracts/ports/runtime/userResponder.ts';
import type { RuntimeTelemetryPort } from '../../contracts/ports/runtime/runtimeTelemetry.ts';
import type {
  OmniKernelInput,
  OmniKernelMcpServeHandle,
  OmniKernelMcpServeOptions,
  OmniKernelMcpHandle,
  OmniKernelParts,
  OmniKernelWorkbenchHandle,
  OmniKernelWorkbenchOptions,
} from './omniKernelTypes.ts';
import { ConfigFactory } from '../config/configFactory.ts';
import { Runtime } from '../composition/runtime.ts';
import { Agent } from '../core/agent.ts';
import { MockModel } from '../adapters/model/mockModel.ts';
import { JsonlStorage } from '../adapters/storage/jsonlStorage.ts';
import { SilentEventPort } from '../adapters/event/silentEventPort.ts';
import { WorkbenchHub } from '../workbench/workbenchHub.ts';
import { WorkbenchServer } from '../workbench/workbenchServer.ts';
import { McpServersBridge } from '../adapters/mcp/mcpServersBridge.ts';
import { McpHttpAssembly } from '../adapters/mcp/mcpHttpAssembly.ts';
import { JsonlRuntimeTelemetry } from '../adapters/telemetry/jsonlRuntimeTelemetry.ts';
import { ReceiptAssembler } from './omniKernelReceipts.ts';
import {
  ReceiptObservingEventPort,
  TeeEventPort,
} from './omniKernelEventPorts.ts';
import { log } from '../util/logger.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/**
 * OmniKernel 装配器：只负责「把可选能力按 fail-closed 顺序装起来」，不持有句柄状态。
 *
 * 用构造回调注入 `OmniKernel` 的构造：装配器不 import 句柄类，避免「句柄 → 装配器 → 句柄」
 * 的运行时环；`OmniKernel.create` 传入 `(parts) => new OmniKernel(parts)` 即可。
 */
export class OmniKernelAssembler {
  private constructor() {}

  /**
   * 一次调用装配内核的全部宿主侧能力。
   * @param input 见 {@link OmniKernelInput}。
   * @param construct 句柄构造回调（由 `OmniKernel.create` 提供）。
   * @returns 已就绪的内核句柄。
   */
  public static async assemble<T>(
    input: OmniKernelInput,
    construct: (parts: OmniKernelParts) => T,
  ): Promise<T> {
    const configPart = input.config ?? {};
    const workspaceRoot = resolve(
      input.workspaceRoot ?? configPart.workspaceRoot ?? process.cwd(),
    );
    const storage =
      input.storage ??
      configPart.storage ??
      new JsonlStorage(join(workspaceRoot, '.omniharness', 'sessions'));
    const model = input.model ?? configPart.model ?? OmniKernelAssembler.defaultModel();

    // ---- 回执链（先建：事件观察者要挂它） ----
    const receiptOptions = ReceiptAssembler.resolveOptions(input.receipts);
    const receipts =
      receiptOptions === undefined
        ? undefined
        : await ReceiptAssembler.build(receiptOptions, workspaceRoot);

    // ---- 工作台 hub（先建：配置的 events / userResponder 要指向它） ----
    const workbenchEnabled = input.workbench !== false;
    const workbenchOptions: OmniKernelWorkbenchOptions =
      typeof input.workbench === 'object' ? input.workbench : {};
    const hub = workbenchEnabled ? new WorkbenchHub() : undefined;

    // 事件出口：显式 events + hub 双写；回执观察者包最外层（只观察，不改变消费者语义）。
    const fanout = OmniKernelAssembler.buildFanout(configPart.events, hub);
    const observedEvents =
      receipts === undefined
        ? fanout
        : new ReceiptObservingEventPort(fanout, receipts.recorder);

    const userResponder: UserResponder | undefined = configPart.userResponder ?? hub;
    const mcpServers = input.mcpServers ?? configPart.mcpServers;
    const telemetry =
      input.telemetry === false
        ? undefined
        : (OmniKernelAssembler.resolveTelemetry(input.telemetry, workspaceRoot) ??
          configPart.runtimeTelemetry);

    const config = ConfigFactory.build({
      ...configPart,
      workspaceRoot,
      maxSteps: input.maxSteps ?? configPart.maxSteps ?? 0,
      model,
      storage,
      events: observedEvents,
      ...(userResponder === undefined ? {} : { userResponder }),
      ...(mcpServers === undefined ? {} : { mcpServers }),
      ...(input.approvals === undefined ? {} : { approvals: input.approvals }),
      ...(input.sandbox === undefined ? {} : { sandbox: input.sandbox }),
      // 显式 undefined 也要写回：`telemetry:false` 必须能压过 `config.runtimeTelemetry`。
      runtimeTelemetry: telemetry,
    });
    const runtime = Runtime.createRuntime(config);
    const agent = new Agent(runtime);

    // ---- 插件装载（enabled ⇒ 启动即装载；逐件告警不断链） ----
    if (config.pluginStack !== undefined) {
      try {
        const loaded = await config.pluginStack.loadInstalled();
        if (loaded.length > 0) {
          log.info('embed.plugins.loaded', { plugins: loaded });
        }
      } catch (error) {
        // 半初始化插件必须回收（worker 线程不会自己退出）。
        await config.pluginStack.disposeAll().catch(() => undefined);
        throw error;
      }
    }

    // ---- 工作台服务器（listen 失败即整体失败：不返回「看起来有 UI」的半成品） ----
    let workbench: OmniKernelWorkbenchHandle | undefined;
    if (workbenchEnabled && hub !== undefined) {
      const server = WorkbenchServer.create({
        storage,
        hub,
        http: {
          host: workbenchOptions.host ?? '127.0.0.1',
          port: workbenchOptions.port ?? 0,
          ...(workbenchOptions.token === undefined ? {} : { token: workbenchOptions.token }),
        },
        ...(workbenchOptions.corsOrigin === undefined
          ? {}
          : { corsOrigin: workbenchOptions.corsOrigin }),
        ...(workbenchOptions.discoverSessions === undefined
          ? { discoverSessions: () => OmniKernelAssembler.discoverStoredSessions(storage) }
          : { discoverSessions: workbenchOptions.discoverSessions }),
      });
      try {
        const address = await server.listen();
        workbench = {
          server,
          hub,
          host: address.host,
          port: address.port,
          url: address.url,
          token: workbenchOptions.token,
        };
      } catch (error) {
        await server.close().catch(() => undefined);
        await config.pluginStack?.disposeAll().catch(() => undefined);
        throw error;
      }
    }

    // ---- MCP 客户端（未配置 = 零连接；失败即清理工作台后抛错） ----
    let mcp: OmniKernelMcpHandle | undefined;
    try {
      const bridge = await McpServersBridge.startFromRuntime(runtime, {
        ...(input.mcp?.connector === undefined ? {} : { connector: input.mcp.connector }),
        ...(input.mcp?.timeoutMs === undefined ? {} : { timeoutMs: input.mcp.timeoutMs }),
        ...(input.mcp?.allowedServers === undefined
          ? {}
          : { allowedServers: input.mcp.allowedServers }),
      });
      if (bridge !== undefined) {
        mcp = { bridge, tools: bridge.tools() };
      }
    } catch (error) {
      await workbench?.server.close().catch(() => undefined);
      await config.pluginStack?.disposeAll().catch(() => undefined);
      throw error;
    }

    // ---- MCP 服务端发布（缺省关；开启后外部客户端可调本内核，与本地同一道门禁） ----
    let mcpServe: OmniKernelMcpServeHandle | undefined;
    const mcpServeInput = input.mcpServe;
    if (mcpServeInput === true || typeof mcpServeInput === 'object') {
      const options: OmniKernelMcpServeOptions =
        typeof mcpServeInput === 'object' ? mcpServeInput : {};
      const path = options.path ?? '/mcp';
      const server = McpHttpAssembly.create(runtime, {
        workspaceRoot,
        http: {
          host: options.host ?? '127.0.0.1',
          port: options.port ?? 0,
          path,
          ...(options.token === undefined ? {} : { token: options.token }),
          ...(options.corsOrigin === undefined ? {} : { corsOrigin: options.corsOrigin }),
          ...(options.bodyLimitBytes === undefined
            ? {}
            : { bodyLimitBytes: options.bodyLimitBytes }),
          ...(options.readTimeoutMs === undefined
            ? {}
            : { readTimeoutMs: options.readTimeoutMs }),
        },
      });
      try {
        const address = await server.listen();
        mcpServe = {
          server,
          host: address.host,
          port: address.port,
          url: `http://${address.host}:${String(address.port)}${path}`,
        };
      } catch (error) {
        mcp?.bridge.close();
        await workbench?.server.close().catch(() => undefined);
        await config.pluginStack?.disposeAll().catch(() => undefined);
        throw error;
      }
    }

    return construct({
      workspaceRoot,
      config,
      runtime,
      agent,
      model,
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
  }

  /**
   * 解析遥测开关：`true` = 缺省目录；`{dir|path}` = 落盘选项；端口 = 原样；缺省/`false` = 不启用。
   * @param input 入参。
   * @param workspaceRoot 工作区根（缺省目录用）。
   * @returns 遥测端口；不启用时为 undefined。
   */
  private static resolveTelemetry(
    input: OmniKernelInput['telemetry'],
    workspaceRoot: string,
  ): RuntimeTelemetryPort | undefined {
    if (input === undefined || input === false) return undefined;
    if (OmniKernelAssembler.isTelemetryPort(input)) return input;
    if (input === true) {
      return new JsonlRuntimeTelemetry({
        dir: join(workspaceRoot, '.omniharness', 'telemetry'),
      });
    }
    return new JsonlRuntimeTelemetry({
      // 空对象也落到缺省目录：`telemetry: {}` 不应变成「开了但什么都不写」。
      ...(input.dir === undefined && input.path === undefined
        ? { dir: join(workspaceRoot, '.omniharness', 'telemetry') }
        : {}),
      ...(input.dir === undefined ? {} : { dir: input.dir }),
      ...(input.path === undefined ? {} : { path: input.path }),
    });
  }

  /**
   * 判断是否为遥测端口（结构判据：record/read/verify 齐全）。
   * @param value 任意值。
   * @returns 是端口时为 true。
   */
  private static isTelemetryPort(value: unknown): value is RuntimeTelemetryPort {
    if (typeof value !== 'object' || value === null) return false;
    const candidate = value as Partial<RuntimeTelemetryPort>;
    return (
      typeof candidate.record === 'function' &&
      typeof candidate.read === 'function' &&
      typeof candidate.verify === 'function'
    );
  }

  /**
   * 缺省模型：显式说明这是演示适配器（不静默假装能连真实厂商）。
   * @returns MockModel。
   */
  private static defaultModel(): ModelPort {
    log.warn('embed.model.default_mock', {
      note: KernelTexts.get('omniKernelAssembler.defaultModel.note.1'),
    });
    return new MockModel();
  }

  /**
   * 缺省历史会话发现：优先问存储后端，文件型回退扫目录。
   * @param storage 当前存储端口。
   * @returns 会话 id 列表（排序稳定）；失败/无位置时为空。
   */
  private static async discoverStoredSessions(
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
      const names = await readdir(location);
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
  private static buildFanout(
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
