/**
 * `createOmniKernel` —— 一次调用把内核的**全部宿主侧能力**装配好。
 *
 * ## 为什么需要这个文件
 *
 * `ConfigFactory.build` 是内核的组合根，但它只解决「端口 → ResolvedConfig」这一段。
 * 一个宿主要把内核**真正用起来**，还要自己完成这些事：
 *
 *   1. 选模型 / 存储 / 审批 / 沙箱四个必填端口（缺一个就启动不了）；
 *   2. 建 `WorkbenchHub`、建 `WorkbenchServer`、listen、把 hub 同时注入 events 与 userResponder；
 *   3. 读 `config.mcpServers` 并调 `McpServersBridge.start`，收尾时反注册；
 *   4. 需要对外发布时，还要从 `runtime` 抽出工具面与门禁构造 MCP 服务端；
 *   5. 给每次工具调用签一条回执（`ReceiptChain`）并组装审计包；
 *   6. 记住哪些能力真的开了（否则「全部能力」只能靠读代码猜）。
 *
 * 这些胶水代码此前每个宿主都要各写一遍（应用仓库的 `kernel-compat/` 与 17 个域文件
 * 就是这么长出来的）。本文件把它们收进内核**一次**，宿主只留：
 *
 * ```ts
 * import { createOmniKernel } from '@omniharness/kernel';
 *
 * const kernel = await createOmniKernel({ workspaceRoot: process.cwd(), model });
 * const result = await kernel.runTask('把端口改成 8787');
 * console.log(kernel.capabilities()); // 哪些能力已通电，一眼可见
 * await kernel.close();
 * ```
 *
 * ## 默认值的取舍
 *
 * - **模型缺省 `MockModel`**：与 `examples/headless.mjs` 同一口径——零凭据可跑；
 * 真实宿主必须显式注入 `ModelPort`（不静默用本机凭据，避免「开发机配置击穿安全默认」）。
 * - **存储缺省 `JsonlStorage`**：落在 `<workspace>/.omniharness/sessions`，会话可回放；
 * 进程内演示可显式给 `MemoryStorage`。
 * - **审批 / 沙箱缺省仍是 fail-closed**（`DenyApproval` + OS 隔离探测）：本文件不放宽内核安全默认。
 * - **工作台缺省开**：回环 `127.0.0.1:0`，`close()` 会关掉；`workbench: false` 可关。
 * - **回执缺省开**：每次工具调用自动入链并签名（现场生成 Ed25519 密钥，公钥经
 * `receipts.trustStore()` 交给复核方；跨进程对账需注入持久 `signer`）；`receipts: false` 可关。
 * - **MCP 客户端**：仅当 `mcpServers` 非空时连接，未配置 = 零连接零开销。
 * - **MCP 服务端**：缺省关；`mcpServe: true` 才回环发布 `/mcp`（外部客户端与本地过同一道门禁）。
 *
 * 任何高级配置仍可经 `config` 透传（内存 / 技能 / 预算 / 计划态 / RBAC / selfVerify /
 * 遥测 / modelRouter …），本文件不复制 `OmniHarnessConfig` 的字段表。
 */
import { ErrorMessage } from '../util/errorMessage.ts';
import { createHash } from 'node:crypto';
import { readdir, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

import type { OmniHarnessConfig } from '../../contracts/ports/config/omniHarnessConfig.ts';
import type { ResolvedConfig } from '../../contracts/ports/config/resolvedConfig.ts';
import type { OmniHarnessRuntime } from '../../contracts/ports/composition/omniHarnessRuntime.ts';
import type { ModelPort } from '../../contracts/ports/model/model.ts';
import type { StoragePort } from '../../contracts/ports/memory/storage.ts';
import type { EventPort } from '../../contracts/ports/runtime/eventPort.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import type { ApprovalPort } from '../../contracts/ports/runtime/approval.ts';
import type { SandboxPort } from '../../contracts/ports/runtime/sandbox.ts';
import type { UserResponder } from '../../contracts/ports/runtime/userResponder.ts';
import type { McpServerConfig } from '../../contracts/ports/mcp/mcpServerConfig.ts';
import type { McpConnectorPort } from '../../contracts/ports/mcp/mcpConnectorPort.ts';
import type { AuditPack } from '../../contracts/ports/receipts/auditPack.ts';
import type { ActionReceipt } from '../../contracts/ports/receipts/actionReceipt.ts';
import type { SignedExecutionCertificate } from '../../contracts/ports/receipts/executionCertificate.ts';
import type { SignedAuditBundle } from '../receipts/auditBundle.ts';
import type { SignedDisclosurePack } from '../../contracts/ports/receipts/disclosurePack.ts';
import type { AnchorPort } from '../../contracts/ports/receipts/anchorPort.ts';
import type { SignedReceiptSummary } from '../../contracts/ports/receipts/receiptSummary.ts';
import type { ReceiptAppendRequest } from '../../contracts/ports/receipts/receiptChainPort.ts';

import { ConfigFactory } from '../config/configFactory.ts';
import { Runtime } from '../composition/runtime.ts';
import { Agent } from '../core/agent.ts';
import type { AgentResult } from '../../contracts/ports/runtime/agent.ts';
import type { ImageContent, FileAttachment } from '../../contracts/ports/model/model.ts';
import { MockModel } from '../adapters/model/mockModel.ts';
import { JsonlStorage } from '../adapters/storage/jsonlStorage.ts';
import { SilentEventPort } from '../adapters/event/silentEventPort.ts';
import { ReceiptChain, type ReceiptSigner } from '../receipts/receiptChain.ts';
import { AuditPacks } from '../receipts/auditPack.ts';
import { ExecutionCertificates } from '../receipts/executionCertificate.ts';
import { AuditBundles } from '../receipts/auditBundle.ts';
import { AuditDeliveries, type AuditDeliveryOptions } from '../receipts/auditDelivery.ts';
import { DisclosurePacks } from '../receipts/disclosurePack.ts';
import { JoseReceiptSigner } from '../receipts/anchors/joseSigner.ts';
import { ReceiptAppender, ReceiptStore, type ReceiptPersistOptions } from './receiptPersistence.ts';
import { WorkbenchHub } from '../workbench/workbenchHub.ts';
import { WorkbenchServer } from '../workbench/workbenchServer.ts';
import { McpServersBridge } from '../adapters/mcp/mcpServersBridge.ts';
import { McpHttpAssembly } from '../adapters/mcp/mcpHttpAssembly.ts';
import { JsonlRuntimeTelemetry } from '../adapters/telemetry/jsonlRuntimeTelemetry.ts';
import type { RuntimeTelemetryPort } from '../../contracts/ports/runtime/runtimeTelemetry.ts';
import { log } from '../util/logger.ts';

/** 工作台选项（缺省回环 + 内核分配端口）。 */
export interface OmniKernelWorkbenchOptions {
  /** 绑定地址（缺省 `127.0.0.1`；非回环绑定必须给 token，fail-closed）。 */
  readonly host?: string | undefined;
  /** 端口（缺省 0 = 内核分配）。 */
  readonly port?: number | undefined;
  /** 鉴权令牌（缺省回落 `OMNI_SERVE_TOKEN`；回环绑定可空）。 */
  readonly token?: string | undefined;
  /** CORS 策略（缺省 `'loopback'`；`'*'` 自担风险）。 */
  readonly corsOrigin?: string | undefined;
  /** 历史会话侧边栏数据源（可选）。 */
  readonly discoverSessions?: (() => Promise<readonly string[]>) | undefined;
}

/** 回执选项。 */
export interface OmniKernelReceiptOptions {
  /** 链身份（缺省 `omnikernel`；单 issuer 单链）。 */
  readonly issuerId?: string | undefined;
  /** 自定义签名器（缺省现场生成 Ed25519；与 `sign: false` 互斥）。 */
  readonly signer?: ReceiptSigner | undefined;
  /** 是否签名（缺省 true；`false` 时回执如实 `signature: null`，不可 `signSummary`）。 */
  readonly sign?: boolean | undefined;
  /** RFC 3161 锚定端口（缺省不锚定，回执 `anchors: []`）。 */
  readonly anchor?: AnchorPort | undefined;
  /** 是否自动为每次工具调用记一条回执（缺省 true）。 */
  readonly toolCalls?: boolean | undefined;
  /**
   * 跨重启持久化：`true` 落 `<workspace>/.omniharness/receipts`；也可给目录 / `.jsonl` 路径 /
   * `{dir,path,keyPath}`。缺省 false（纯内存，行为与上一版一致）。
   */
  readonly persist?: boolean | string | ReceiptPersistOptions | undefined;
  /**
   * 运行级执行证书（M14）：`true` 时每个 `runTask/resume/fork` 结束自动签发并落盘
   * （目录缺省在回执存档旁 `certificates/`）；也可给目录路径。缺省 false。
   * 需要签名器（`sign:false` 时无法签发，显式调用 `kernel.certificate()` 会抛错）。
   */
  readonly certificates?: boolean | string | undefined;
}

export type { ReceiptPersistOptions } from './receiptPersistence.ts';

/** 审计包导出结果（可交给第三方离线复核的三件套）。 */
export interface OmniKernelReceiptBundle {
  readonly directory: string;
  readonly packPath: string;
  readonly trustPath: string;
  /** 未签名链没有摘要文件（不伪造「可信摘要」）。 */
  readonly summaryPath?: string | undefined;
}

/** 单文件审计包导出结果（M16：事件 + 证书 + 回执 + 整包签名）。 */
export interface OmniKernelAuditBundle {
  readonly directory: string;
  /** 裸包路径（M20 交付编码未启用时写入；交付模式省略）。 */
  readonly bundlePath?: string;
  /** M20 交付模式：交付清单与分片路径。 */
  readonly manifestPath?: string;
  readonly partPaths?: readonly string[];
  /** M20 交付模式：实际使用的编码形态。 */
  readonly delivery?: {
    readonly gzip: boolean;
    readonly encrypted: boolean;
    readonly shards: number;
  };
  readonly trustPath: string;
  /** 审计包摘要（JCS SHA-256；可放公告/锚定）。 */
  readonly digestPath: string;
  readonly digest: string;
  /** 已签名包（`verifyAuditBundle(signed, {trustStore})` 可直接复核）。 */
  readonly signed: SignedAuditBundle;
}

/** 披露选择：只交某会话的哪些事件（下标 0 起）。 */
export interface OmniKernelDisclosureSelection {
  readonly sessionId: string;
  readonly indices: readonly number[];
}

/** 选择性披露包导出结果（M18：子集事件 + 包含证明 + 必需回执前缀）。 */
export interface OmniKernelDisclosurePack {
  readonly directory: string;
  readonly packPath: string;
  readonly trustPath: string;
  /** 披露包摘要（JCS SHA-256；可放公告/锚定）。 */
  readonly digestPath: string;
  readonly digest: string;
  /** 已签名包（`verifyDisclosurePack(signed, {trustStore})` 可直接复核）。 */
  readonly signed: SignedDisclosurePack;
}

/** MCP 客户端选项。 */
export interface OmniKernelMcpOptions {
  /** 连接器覆盖（测试/自定义传输）；缺省 SDK 连接器（stdio / Streamable HTTP+SSE + auth）。 */
  readonly connector?: McpConnectorPort | undefined;
  /** 每服务器连接/请求超时（毫秒）。 */
  readonly timeoutMs?: number | undefined;
  /** 允许的服务器白名单（fail-closed；缺省读环境变量/全允许）。 */
  readonly allowedServers?: readonly string[] | undefined;
}

/** MCP **服务端**发布选项（让外部 MCP 客户端调本内核；缺省关闭）。 */
export interface OmniKernelMcpServeOptions {
  /** 绑定地址（缺省 `127.0.0.1`；非回环绑定必须给 token，fail-closed）。 */
  readonly host?: string | undefined;
  /** 端口（缺省 0 = 内核分配）。 */
  readonly port?: number | undefined;
  /** 端点路径（缺省 `/mcp`；必须以 `/` 开头）。 */
  readonly path?: string | undefined;
  /** Bearer 令牌（非空时所有请求都要求；非回环绑定必须非空）。 */
  readonly token?: string | undefined;
  /** CORS origin（缺省仅回环回显）。 */
  readonly corsOrigin?: string | undefined;
  /** 请求体上限（字节，缺省 1 MiB）。 */
  readonly bodyLimitBytes?: number | undefined;
  /** 读请求体超时（毫秒，缺省 10 s）。 */
  readonly readTimeoutMs?: number | undefined;
}

/** 长期运行遥测选项（`true` = 缺省落 `<workspace>/.omniharness/telemetry`）。 */
export interface OmniKernelTelemetryOptions {
  /** 落盘目录（文件固定名 `runtime-telemetry.log`）。 */
  readonly dir?: string | undefined;
  /** 直接指定文件路径（优先于 `dir`）。 */
  readonly path?: string | undefined;
}

/**
 * `createOmniKernel` 入参。
 *
 * 顶层字段是高频旋钮；其余全部经 `config`（`Partial<OmniHarnessConfig>`）透传——
 * 这样新增内核能力时**不需要同步改本接口**，也就不会出现「字段声明了但装配没接」。
 */
export interface OmniKernelInput {
  /** 工作区根（缺省 `process.cwd()`；工具工作区 + 沙箱白名单根）。 */
  readonly workspaceRoot?: string | undefined;
  /** 模型端口（缺省 `MockModel`；真实宿主必须显式给）。 */
  readonly model?: ModelPort | undefined;
  /** 存储端口（缺省 `JsonlStorage`，落在 `<workspace>/.omniharness/sessions`）。 */
  readonly storage?: StoragePort | undefined;
  /** 审批端口（缺省 `DenyApproval`，fail-closed）。 */
  readonly approvals?: ApprovalPort | undefined;
  /** 沙箱端口（缺省探测 OS 级隔离，探测不到落 PolicySandbox + warn）。 */
  readonly sandbox?: SandboxPort | undefined;
  /** 单任务步数上限（缺省 0 = 不限）。 */
  readonly maxSteps?: number | undefined;
  /** 任意内核配置透传（内存 / 技能 / 预算 / 计划态 / RBAC / selfVerify / 遥测 / modelRouter…）。 */
  readonly config?: Partial<OmniHarnessConfig> | undefined;
  /** 工作台：`false` 关闭；缺省（undefined/true）回环启动。 */
  readonly workbench?: boolean | OmniKernelWorkbenchOptions | undefined;
  /** MCP 客户端服务器清单（缺省读 `config.mcpServers`）。 */
  readonly mcpServers?: readonly McpServerConfig[] | undefined;
  /** MCP 客户端选项。 */
  readonly mcp?: OmniKernelMcpOptions | undefined;
  /** MCP **服务端**发布：`true` 或缺省选项对象即回环启动；缺省（undefined/false）不发布。 */
  readonly mcpServe?: boolean | OmniKernelMcpServeOptions | undefined;
  /** 长期运行遥测：`true` 落缺省目录，或给目录/文件/端口；缺省沿用 `config.runtimeTelemetry`。 */
  readonly telemetry?: boolean | OmniKernelTelemetryOptions | RuntimeTelemetryPort | undefined;
  /** 回执：`false` 关闭；缺省（undefined/true）自动签工具回执。 */
  readonly receipts?: boolean | OmniKernelReceiptOptions | undefined;
}

/** 工作台句柄（UI 只做呈现所需的一切）。 */
export interface OmniKernelWorkbenchHandle {
  readonly server: WorkbenchServer;
  readonly hub: WorkbenchHub;
  readonly host: string;
  readonly port: number;
  /** `/health` 地址。 */
  readonly url: string;
  /** 浏览器 UI 入口（带 token；未配 token 时等于 `url`）。 */
  readonly token: string | undefined;
}

/** 回执句柄。 */
export interface OmniKernelReceiptsHandle {
  readonly chain: ReceiptChain;
  readonly issuerId: string;
  /** 是否注入了签名器（false = 回执如实未签名）。 */
  readonly signed: boolean;
  /** 是否注入了锚定器（false = `anchors: []`）。 */
  readonly anchored: boolean;
  /** 是否跨重启持久化（false = 纯内存）。 */
  readonly persisted: boolean;
  /** 是否自动签发运行级执行证书。 */
  readonly certificates: boolean;
  /** 回执存档路径（`persist` 开启时）。 */
  readonly receiptsPath?: string | undefined;
  /** 执行证书目录（`certificates` 开启时）。 */
  readonly certificatesPath?: string | undefined;
  /** 签名私钥路径（`persist` 且签名时；**私钥勿提交**）。 */
  readonly keyPath?: string | undefined;
  /** 等待自动回执队列落链（`close()` 会调用；宿主也可在导出前主动调）。 */
  flush(): Promise<void>;
  /** 当前链的审计包（`{issuerId, exportedAt, receipts}`）。 */
  pack(): AuditPack;
  /** 链尾可信摘要（需签名器；未签名链会抛可行动错误）。 */
  signSummary(): Promise<SignedReceiptSummary>;
  /** 自签场景的信任根（`{ [kid]: SPKI PEM }`）；自定义签名器返回空表。 */
  trustStore(): Readonly<Record<string, string>>;
  /**
   * 把当前链导出为审计包三件套：`pack.json` + `trust.json` +（有签名时）`summary.json`。
   * @param directory 目标目录（缺省 `<workspace>/.omniharness/audit-bundles/<issuer>-<时间>`）。
   * @returns 生成的文件路径。
   */
  exportBundle(directory?: string): Promise<OmniKernelReceiptBundle>;
}

/** MCP 客户端句柄。 */
export interface OmniKernelMcpHandle {
  readonly bridge: McpServersBridge;
  /** 已注册进工具面的远端工具名。 */
  readonly tools: readonly string[];
}

/** MCP 服务端发布句柄（外部客户端调本内核）。 */
export interface OmniKernelMcpServeHandle {
  /** 协议层服务器（`/health` 与 JSON-RPC 端点）。 */
  readonly server: ReturnType<typeof McpHttpAssembly.create>;
  readonly host: string;
  readonly port: number;
  /** 外部客户端应连接的 JSON-RPC 端点（含 path）。 */
  readonly url: string;
}

/** 能力清单（「全部能力」的可核对外形；计数随运行实时变化）。 */
export interface OmniKernelCapabilities {
  readonly workspaceRoot: string;
  readonly model: string;
  readonly storage: string;
  readonly tools: number;
  readonly skills: number;
  readonly longTermMemory: boolean;
  readonly planMode: boolean;
  readonly approvals: string;
  readonly sandbox: string;
  readonly workbench:
    | { readonly host: string; readonly port: number; readonly url: string }
    | undefined;
  readonly mcp: { readonly tools: readonly string[] } | undefined;
  readonly mcpServe: { readonly url: string } | undefined;
  readonly receipts:
    | {
        readonly issuerId: string;
        readonly signed: boolean;
        readonly anchored: boolean;
        readonly persisted: boolean;
        readonly certificates: boolean;
        readonly count: number;
      }
    | undefined;
  readonly embedding: boolean;
  /** (M23) 媒体抽帧栈（view_image / view_media 的地基，恒装配）。 */
  readonly mediaStack: boolean;
  /** (M23) 插件体系切片（`plugin.enabled` 门控）。 */
  readonly pluginStack: boolean;
  /** (M23) 统一资产协议切片（`capability.enabled` 门控）。 */
  readonly capabilityStack: boolean;
  readonly evolution: boolean;
  readonly native: boolean;
  readonly telemetry: boolean;
}

/**
 * 一个已经装配完成的内核句柄：主循环 + 全部端口 + 可选的工作台 / MCP 客户端 / MCP 服务端 / 回执。
 *
 * 句柄上的 `runtime` 是逃生口：任何没被本类代理的能力都仍可按内核契约直接使用。
 */
export class OmniKernel {
  /** 工作区根（工具 / 沙箱 / 存储的根）。 */
  public readonly workspaceRoot: string;
  /** 已解析配置（全部端口已装配）。 */
  public readonly config: ResolvedConfig;
  /** 运行时组合根（端口逃生口）。 */
  public readonly runtime: OmniHarnessRuntime;
  /** 主循环（本类代理了 runTask/resume/fork/cancel）。 */
  public readonly agent: Agent;
  /** 实际生效的模型端口。 */
  public readonly model: ModelPort;
  /** 实际生效的存储端口。 */
  public readonly storage: StoragePort;
  /** 工作台句柄（`workbench: false` 时 undefined）。 */
  public readonly workbench: OmniKernelWorkbenchHandle | undefined;
  /** MCP 客户端句柄（未配置 mcpServers 时 undefined）。 */
  public readonly mcp: OmniKernelMcpHandle | undefined;
  /** MCP 服务端发布句柄（未开启 mcpServe 时 undefined）。 */
  public readonly mcpServe: OmniKernelMcpServeHandle | undefined;
  /** 回执句柄（`receipts: false` 时 undefined）。 */
  public readonly receipts: OmniKernelReceiptsHandle | undefined;
  /** 执行证书目录（`receipts.certificates` 开启时；显式 `certificate()` 不受此限）。 */
  public readonly certificatesDir: string | undefined;
  /** 长期运行遥测端口（`telemetry` 未启用时 undefined）。 */
  public readonly telemetry: RuntimeTelemetryPort | undefined;
  /** 执行证书签名器（与回执共用；无签名器时不能签发证书）。 */
  private readonly certificateSigner: ReceiptSigner | undefined;

  /** 本句柄最终生效的事件端口（已含工作台扇出与回执观察）。 */
  private readonly events: EventPort;
  /** close 的幂等缓存。 */
  private closed: Promise<void> | undefined;

  public constructor(parts: {
    readonly workspaceRoot: string;
    readonly config: ResolvedConfig;
    readonly runtime: OmniHarnessRuntime;
    readonly agent: Agent;
    readonly model: ModelPort;
    readonly storage: StoragePort;
    readonly events: EventPort;
    readonly workbench?: OmniKernelWorkbenchHandle | undefined;
    readonly mcp?: OmniKernelMcpHandle | undefined;
    readonly mcpServe?: OmniKernelMcpServeHandle | undefined;
    readonly receipts?: OmniKernelReceiptsHandle | undefined;
    readonly certificatesDir?: string | undefined;
    readonly certificateSigner?: ReceiptSigner | undefined;
    readonly telemetry?: RuntimeTelemetryPort | undefined;
  }) {
    this.workspaceRoot = parts.workspaceRoot;
    this.config = parts.config;
    this.runtime = parts.runtime;
    this.agent = parts.agent;
    this.model = parts.model;
    this.storage = parts.storage;
    this.events = parts.events;
    this.workbench = parts.workbench;
    this.mcp = parts.mcp;
    this.mcpServe = parts.mcpServe;
    this.receipts = parts.receipts;
    this.certificatesDir = parts.certificatesDir;
    this.certificateSigner = parts.certificateSigner;
    this.telemetry = parts.telemetry;
  }

  /** 执行一次新任务（委托 `Agent.runTask`；开启证书时自动签发）。 */
  public async runTask(
    prompt: string,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
    sessionId?: string,
  ): Promise<AgentResult> {
    const result = await this.agent.runTask(prompt, images, files, sessionId);
    await this.issueCertificate(result.sessionId);
    return result;
  }

  /** 续跑既有会话（委托 `Agent.resume`；开启证书时自动签发）。 */
  public async resume(
    sessionId: string,
    prompt: string,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
  ): Promise<AgentResult> {
    const result = await this.agent.resume(sessionId, prompt, images, files);
    await this.issueCertificate(result.sessionId);
    return result;
  }

  /** 分叉会话（委托 `Agent.fork`；开启证书时自动签发）。 */
  public async fork(
    sourceSessionId: string,
    prompt: string,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
  ): Promise<AgentResult> {
    const result = await this.agent.fork(sourceSessionId, prompt, images, files);
    await this.issueCertificate(result.sessionId);
    return result;
  }

  /** 取消在跑回合（缺省全部会话）。 */
  public cancel(reason: 'user' | 'timeout' | 'shutdown' = 'user', sessionId?: string): void {
    this.agent.cancelCurrentRun(reason, sessionId);
  }

  /**
   * 为某个会话签发**运行级执行证书**（事件 Merkle 根 + 回执链尾绑定 + 工具面摘要）。
   *
   * 与回执链的分工：回执证明「每个动作被签发」，证书证明「这整段事件流完整、顺序未被换、
   * 且与回执链尾是同一次运行」。收证方拿事件流 + 证书 + `trustStore()` 离线复核。
   * @param sessionId 会话 id（必须已有事件）。
   * @returns 已签名证书（可直接 JSON 序列化交给复核方）。
   * @throws Error 未启用回执签名器 / 会话无事件。
   */
  public async certificate(sessionId: string): Promise<SignedExecutionCertificate> {
    const signer = this.certificateSigner;
    if (signer === undefined) {
      throw new Error(
        'createOmniKernel: 执行证书需要回执签名器（receipts 开启且未设 sign:false）——' +
          '未签名证书无法证明来源，故不产出',
      );
    }
    const events = await this.agent.eventsOf(sessionId);
    if (events.length === 0) {
      throw new Error(`createOmniKernel: 会话 ${sessionId} 没有事件，无法签发执行证书`);
    }
    // 2026-11-07 审计 P1-17：导出前先把回执队列落链——否则证书的链尾绑定与导出瞬间
    // 的实际链尾可能不同（队列里的在途回执尚未入链），离线复核会假红。
    await this.receipts?.flush();
    const receiptBinding =
      this.receipts === undefined
        ? undefined
        : {
            issuerId: this.receipts.issuerId,
            receiptCount: this.receipts.chain.length(),
            tailHash: this.receipts.chain.tailHash(),
          };
    const certificate = ExecutionCertificates.build({
      events,
      sessionId,
      ...(receiptBinding === undefined ? {} : { receipt: receiptBinding }),
      tools: this.runtime.tools.list(),
    });
    return ExecutionCertificates.sign(certificate, signer);
  }

  /**
   * 导出**单文件审计包**（M16）：事件流 + 执行证书 + 回执链 + 整包签名，一次交付。
   *
   * 与 `receipts.exportBundle()` 的分工：后者只交付回执链三件套（轻、适合动作级复核）；
   * 本方法交付「事件完整性 + 回执 + 证书」的完整运行证明（大，适合归档取证）。
   * @param sessionIds 要打包的会话 id（至少一个；每个会话必须有事件）。
   * @param directory 目标目录（缺省 `<workspace>/.omniharness/audit-bundles/<issuer>-<时间>.bundle`）。
   * @param delivery 交付编码选项（M20，可选）：提供即写「manifest + 分片」而非裸
   *   bundle.json——gzip 压缩 / 口令加密（scrypt+AES-256-GCM）/ 分片；复核仍用同一条
   *   CLI（`verifyBundle.mjs manifest.json trust.json --passphrase=…`，零出网）。
   * @returns 生成的文件路径 + 已签名包 + 摘要（交付模式下 bundlePath 省略、manifestPath/partPaths 出现）。
   * @throws Error 未启用签名器 / 无会话 / 会话无事件 / 落盘失败。
   */
  public async exportAuditBundle(
    sessionIds: readonly string[],
    directory?: string,
    delivery?: AuditDeliveryOptions,
  ): Promise<OmniKernelAuditBundle> {
    const signer = this.certificateSigner;
    const receipts = this.receipts;
    if (signer === undefined || receipts === undefined) {
      throw new Error(
        'createOmniKernel: 审计包需要回执签名器（receipts 开启且未设 sign:false）',
      );
    }
    if (sessionIds.length === 0) {
      throw new Error('createOmniKernel: exportAuditBundle 需要至少一个 sessionId');
    }
    // 2026-11-07 审计 P1-17：导出前 flush 在途回执（链尾与 receipts 必须取自同一时刻）。
    await receipts.flush();
    const allReceipts = receipts.chain.export();
    const runs = [];
    for (const sessionId of sessionIds) {
      const events = await this.agent.eventsOf(sessionId);
      if (events.length === 0) {
        throw new Error(`createOmniKernel: 会话 ${sessionId} 没有事件，无法打包`);
      }
      // 证书绑定的是**全局链当前尾**（issuer 单链跨会话共享）；不要按会话过滤回执——
      // 过滤会破坏 previousReceiptHash 连续性，也会让「链尾前缀」对不上。
      const signedCertificate = await this.certificate(sessionId);
      runs.push({ events, certificate: signedCertificate.certificate });
    }
    const bundle = AuditBundles.build({
      runs,
      receipts: allReceipts,
      exportedAt: new Date().toISOString(),
    });
    const signed = await AuditBundles.sign(bundle, signer);
    const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
    const target =
      directory === undefined
        ? join(
            this.workspaceRoot,
            '.omniharness',
            'audit-bundles',
            `${OmniKernel.safeFilePart(receipts.issuerId)}-${stamp}.bundle`,
          )
        : resolve(directory);
    await mkdir(target, { recursive: true });
    const trustPath = join(target, 'trust.json');
    const digestPath = join(target, 'digest.txt');
    const digest = AuditBundles.digest(bundle);
    // M20：交付编码模式——提供 delivery 选项时写「manifest + 分片」（gzip/加密/分片），
    // 不再写裸 bundle.json；复核走同一条 CLI（verifyBundle.mjs 识别 manifest）。
    if (delivery !== undefined) {
      const artifact = AuditDeliveries.encode(signed as unknown as Record<string, unknown>, delivery);
      const manifestPath = join(target, 'manifest.json');
      await writeFile(manifestPath, `${JSON.stringify(artifact.manifest, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      const partPaths: string[] = [];
      for (const part of artifact.parts) {
        const partPath = join(target, part.name);
        await writeFile(partPath, part.bytes, { mode: 0o600 });
        partPaths.push(partPath);
      }
      await writeFile(trustPath, `${JSON.stringify(receipts.trustStore(), null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      await writeFile(digestPath, `${digest}\n`, { encoding: 'utf8', mode: 0o600 });
      return {
        directory: target,
        manifestPath,
        partPaths,
        delivery: {
          gzip: artifact.manifest.encoding.gzip,
          encrypted: artifact.manifest.encoding.encrypted,
          shards: artifact.manifest.parts.length,
        },
        trustPath,
        digestPath,
        digest,
        signed,
      };
    }
    const bundlePath = join(target, 'bundle.json');
    await writeFile(bundlePath, `${JSON.stringify(signed, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await writeFile(trustPath, `${JSON.stringify(receipts.trustStore(), null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await writeFile(digestPath, `${digest}\n`, { encoding: 'utf8', mode: 0o600 });
    return { directory: target, bundlePath, trustPath, digestPath, digest, signed };
  }

  /**
   * 导出**选择性披露包**（M18）：只交子集事件仍可离线复核的最小披露交付物。
   *
   * 与 `exportAuditBundle()` 的分工：后者交付全量事件流（归档取证）；本方法只为
   * 选中事件附包含证明（M14），未选事件不出包；回执链裁剪到证书绑定的必需前缀。
   * 证书仍绑定导出时的全局链尾（与 `certificate()` 同实现）。
   * @param selections 每会话的披露选择（indices 为事件下标，0 起）。
   * @param directory 目标目录（缺省 `<workspace>/.omniharness/audit-bundles/<issuer>-<时间>.disclosure`）。
   * @returns 生成的文件路径 + 已签名包 + 摘要。
   * @throws Error 未启用签名器 / 无选择 / 会话无事件 / 披露下标越界或重复。
   */
  public async exportDisclosurePack(
    selections: readonly OmniKernelDisclosureSelection[],
    directory?: string,
  ): Promise<OmniKernelDisclosurePack> {
    const signer = this.certificateSigner;
    const receipts = this.receipts;
    if (signer === undefined || receipts === undefined) {
      throw new Error(
        'createOmniKernel: 披露包需要回执签名器（receipts 开启且未设 sign:false）',
      );
    }
    if (selections.length === 0) {
      throw new Error('createOmniKernel: exportDisclosurePack 需要至少一个会话的披露选择');
    }
    const runs = [];
    for (const selection of selections) {
      const events = await this.agent.eventsOf(selection.sessionId);
      if (events.length === 0) {
        throw new Error(
          `createOmniKernel: 会话 ${selection.sessionId} 没有事件，无法披露`,
        );
      }
      // 证书绑定导出时的全局链尾（issuer 单链跨会话共享）；下标指全量流中的位置。
      const signedCertificate = await this.certificate(selection.sessionId);
      runs.push({
        events,
        indices: selection.indices,
        certificate: signedCertificate.certificate,
      });
    }
    const pack = DisclosurePacks.build({
      runs,
      receipts: receipts.chain.export(),
      exportedAt: new Date().toISOString(),
    });
    const signed = await DisclosurePacks.sign(pack, signer);
    const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
    const target =
      directory === undefined
        ? join(
            this.workspaceRoot,
            '.omniharness',
            'audit-bundles',
            `${OmniKernel.safeFilePart(receipts.issuerId)}-${stamp}.disclosure`,
          )
        : resolve(directory);
    await mkdir(target, { recursive: true });
    const packPath = join(target, 'disclosure.json');
    const trustPath = join(target, 'trust.json');
    const digestPath = join(target, 'digest.txt');
    const digest = DisclosurePacks.digest(pack);
    await writeFile(packPath, `${JSON.stringify(signed, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await writeFile(trustPath, `${JSON.stringify(receipts.trustStore(), null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await writeFile(digestPath, `${digest}\n`, { encoding: 'utf8', mode: 0o600 });
    return { directory: target, packPath, trustPath, digestPath, digest, signed };
  }

  /**
   * 自动签发并落盘执行证书（仅 `receipts.certificates` 开启时）。
   * @param sessionId 会话 id。
   * @returns 无返回值；落盘失败会抛错（审计模式不静默丢证书）。
   */
  private async issueCertificate(sessionId: string): Promise<void> {
    if (this.certificatesDir === undefined) return;
    const signed = await this.certificate(sessionId);
    await mkdir(this.certificatesDir, { recursive: true });
    await writeFile(
      join(this.certificatesDir, `${OmniKernel.safeFilePart(sessionId)}.json`),
      `${JSON.stringify(signed, null, 2)}\n`,
      { encoding: 'utf8', mode: 0o600 },
    );
  }

  /** 当前能力清单（每次调用重新取数，不缓存过期状态）。 */
  public capabilities(): OmniKernelCapabilities {
    const workbench = this.workbench;
    const mcp = this.mcp;
    const receipts = this.receipts;
    return {
      workspaceRoot: this.workspaceRoot,
      model: this.model.name,
      storage: this.storage.name,
      tools: this.runtime.tools.list().length,
      skills: this.config.skillRegistry.list().length,
      longTermMemory: this.runtime.longTermMemory !== undefined,
      planMode: this.config.planMode,
      approvals: this.runtime.approvals.name,
      sandbox: this.runtime.sandbox.name,
      workbench:
        workbench === undefined
          ? undefined
          : { host: workbench.host, port: workbench.port, url: workbench.url },
      mcp: mcp === undefined ? undefined : { tools: mcp.tools },
      mcpServe: this.mcpServe === undefined ? undefined : { url: this.mcpServe.url },
      receipts:
        receipts === undefined
          ? undefined
          : {
              issuerId: receipts.issuerId,
              signed: receipts.signed,
              anchored: receipts.anchored,
              persisted: receipts.persisted,
              certificates: receipts.certificates,
              count: receipts.chain.length(),
            },
      embedding: this.runtime.embedding !== undefined,
      mediaStack: this.config.mediaStack !== undefined,
      pluginStack: this.config.pluginStack !== undefined,
      capabilityStack: this.config.capabilityStack !== undefined,
      evolution: this.runtime.evolution !== undefined,
      native: this.runtime.native !== undefined,
      telemetry: this.config.runtimeTelemetry !== undefined,
    };
  }

  /**
   * 收尾（幂等）：取消在跑回合 → 关 MCP 连接 → 落完回执 → 冲刷事件 → 关工作台。
   *
   * 顺序理由：先断外部输入（取消），再断远端工具（MCP），最后才关事件出口——
   * 反过来的话，取消/工具结果会落在已经关闭的 SSE 上。
   */
  public close(): Promise<void> {
    this.closed ??= this.closeOnce();
    return this.closed;
  }

  /**
   * close 的实际动作（只执行一次）。
   * @returns 全部资源释放完成。
   */
  private async closeOnce(): Promise<void> {
    this.agent.cancelCurrentRun('shutdown');
    try {
      this.mcp?.bridge.close();
    } catch (error) {
      log.warn('embed.close.mcp_failed', { error: OmniKernel.messageOf(error) });
    }
    try {
      await this.mcpServe?.server.close();
    } catch (error) {
      log.warn('embed.close.mcp_serve_failed', { error: OmniKernel.messageOf(error) });
    }
    // 2026-11-07 审计 P1-25：插件 worker 线程也属于内核资源——`disposeAll` 此前全仓零调用，
    // close 后 Worker 线程仍活着（进程无法自然退出）。放在 MCP 之后、事件出口之前回收。
    try {
      await this.config.pluginStack?.disposeAll();
    } catch (error) {
      log.warn('embed.close.plugins_failed', { error: OmniKernel.messageOf(error) });
    }
    try {
      await this.receipts?.flush();
    } catch (error) {
      log.warn('embed.close.receipts_failed', { error: OmniKernel.messageOf(error) });
    }
    try {
      await this.events.flush?.();
    } catch (error) {
      log.warn('embed.close.events_failed', { error: OmniKernel.messageOf(error) });
    }
    try {
      await this.workbench?.server.close();
    } catch (error) {
      log.warn('embed.close.workbench_failed', { error: OmniKernel.messageOf(error) });
    }
  }

/**
 * 一次调用装配内核的全部宿主侧能力。
 *
 * 失败语义（fail-closed）：任一环节失败都**清理已建资源后原样抛错**，不返回半装配句柄。
 *
 * @param input 见 {@link OmniKernelInput}。
 * @returns 已就绪的内核句柄（工作台已 listen、MCP 已连接、回执链已建）。
 */
  public static async create(input: OmniKernelInput = {}): Promise<OmniKernel> {
  const configPart = input.config ?? {};
  const workspaceRoot = resolve(input.workspaceRoot ?? configPart.workspaceRoot ?? process.cwd());
  const storage =
    input.storage ??
    configPart.storage ??
    new JsonlStorage(join(workspaceRoot, '.omniharness', 'sessions'));
  const model = input.model ?? configPart.model ?? OmniKernel.defaultModel();

  // ---- 回执链（先建：事件观察者要挂它） ----
  const receiptOptions = OmniKernel.resolveReceiptOptions(input.receipts);
  const receipts =
    receiptOptions === undefined ? undefined : await OmniKernel.buildReceipts(receiptOptions, workspaceRoot);

  // ---- 工作台 hub（先建：配置的 events / userResponder 要指向它） ----
  const workbenchEnabled = input.workbench !== false;
  const workbenchOptions: OmniKernelWorkbenchOptions =
    typeof input.workbench === 'object' ? input.workbench : {};
  const hub = workbenchEnabled ? new WorkbenchHub() : undefined;

  // 事件出口：显式 events + hub 双写；回执观察者包最外层（只观察，不改变任何消费者语义）。
  const baseEvents = configPart.events;
  const fanout = OmniKernel.buildFanout(baseEvents, hub);
  const observedEvents =
    receipts === undefined
      ? fanout
      : new ReceiptObservingEventPort(fanout, receipts.recorder);

  const userResponder: UserResponder | undefined = configPart.userResponder ?? hub;
  const mcpServers = input.mcpServers ?? configPart.mcpServers;
  const telemetry =
    input.telemetry === false
      ? undefined
      : (OmniKernel.resolveTelemetry(input.telemetry, workspaceRoot) ?? configPart.runtimeTelemetry);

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

  // ---- 插件装载（M23 端到端通电：enabled ⇒ 启动即装载；逐件告警不断链） ----
  if (config.pluginStack !== undefined) {
    try {
      const loaded = await config.pluginStack.loadInstalled();
      if (loaded.length > 0) {
        log.info('embed.plugins.loaded', { plugins: loaded });
      }
    } catch (error) {
      // 2026-11-07 审计 P1-29：半初始化插件必须回收（worker 线程不会自己退出）。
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
        ? { discoverSessions: () => OmniKernel.discoverStoredSessions(storage) }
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

  return new OmniKernel({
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
  if (OmniKernel.isTelemetryPort(input)) return input;
  if (input === true) {
    return new JsonlRuntimeTelemetry({ dir: join(workspaceRoot, '.omniharness', 'telemetry') });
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
 * 解析回执开关：`false` 关闭；`true`/缺省 = 全默认（签名 + 自动工具回执）。
 * @param input 入参。
 * @returns 选项；关闭时为 undefined。
 */
  private static resolveReceiptOptions(
  input: OmniKernelInput['receipts'],
): OmniKernelReceiptOptions | undefined {
  if (input === false) return undefined;
  if (input === undefined || input === true) return {};
  return input;
  }

/**
 * 构造回执链与句柄。
 * @param options 回执选项。
 * @returns 句柄 + 观察者。
 */
  private static async buildReceipts(
  options: OmniKernelReceiptOptions,
  workspaceRoot: string,
): Promise<ReceiptsBundle> {
  if (options.sign === false && options.signer !== undefined) {
    throw new Error(
      'createOmniKernel: receipts.sign=false 与 receipts.signer 互斥——要么不签名（signature:null），' +
        '要么注入签名器；两条同时给会让「回执到底签没签」取决于实现顺序，不做静默取舍。',
    );
  }
  const issuerId = options.issuerId ?? 'omnikernel';
  const sign = options.sign !== false;
  if (!sign && options.certificates !== undefined && options.certificates !== false) {
    throw new Error(
      'createOmniKernel: receipts.certificates 与 receipts.sign=false 互斥——' +
        '未签名证书无法证明来源，不产出「看起来像证明」的文件。',
    );
  }
  const paths =
    options.persist === undefined || options.persist === false
      ? undefined
      : ReceiptStore.paths(options.persist, workspaceRoot, issuerId);
  const previous = paths === undefined ? [] : ReceiptStore.load(paths.receiptsPath);
  const hasSignedHistory = previous.some((receipt) => receipt.signature !== null);
  if (!sign && hasSignedHistory) {
    throw new Error(
      `回执存档含签名回执（${paths?.receiptsPath ?? '(内存)'}），但本次 receipts.sign=false：` +
        '拒绝在已签名链上追加未签名回执（审计语义会静默降级）。',
    );
  }
  const signer = await OmniKernel.resolveReceiptSigner(options, sign, paths, hasSignedHistory, issuerId);
  const chain = new ReceiptChain({
    issuerId,
    ...(signer === undefined ? {} : { signer }),
    ...(options.anchor === undefined ? {} : { anchor: options.anchor }),
    ...(previous.length === 0 ? {} : { previous }),
  });
  const trustStore = OmniKernel.trustStoreOf(signer);
  // 有信任根时对**既有链**做一次离线复核：签名被改/前驱断裂在这里就红，而不是等到导出后。
  if (previous.length > 0 && Object.keys(trustStore).length > 0) {
    const verdict = AuditPacks.verify(
      { issuerId, exportedAt: new Date().toISOString(), receipts: previous },
      trustStore,
    );
    if (!verdict.ok) {
      throw new Error(
        `回执存档复核失败（${paths?.receiptsPath ?? '(内存)'}）：` +
          verdict.problems.map((problem) => `${problem.code}@${String(problem.seq)}`).join(' / '),
      );
    }
  }
  const appender = paths === undefined ? undefined : new ReceiptAppender(paths.receiptsPath);
  const certificatesDir = OmniKernel.resolveCertificatesDir(
    options.certificates,
    options.persist,
    workspaceRoot,
    issuerId,
  );
  const recorder = new ActionReceiptRecorder(
    chain,
    options.toolCalls !== false,
    appender === undefined ? undefined : (receipt) => appender.append(receipt),
  );
  const packOf = (): AuditPack => ({
    issuerId,
    exportedAt: new Date().toISOString(),
    receipts: chain.export(),
  });
  const exportBundle = async (directory?: string): Promise<OmniKernelReceiptBundle> => {
    const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
    const target =
      directory === undefined
        ? join(workspaceRoot, '.omniharness', 'audit-bundles', `${OmniKernel.safeFilePart(issuerId)}-${stamp}`)
        : resolve(directory);
    await mkdir(target, { recursive: true });
    const pack = packOf();
    const packPath = join(target, 'pack.json');
    const trustPath = join(target, 'trust.json');
    await writeFile(packPath, `${JSON.stringify(pack, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await writeFile(trustPath, `${JSON.stringify(OmniKernel.trustStoreOf(signer), null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    if (signer === undefined) {
      return { directory: target, packPath, trustPath };
    }
    const summary = await chain.signSummary();
    const summaryPath = join(target, 'summary.json');
    await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    return { directory: target, packPath, trustPath, summaryPath };
  };
  const handle: OmniKernelReceiptsHandle = {
    chain,
    issuerId,
    signed: signer !== undefined,
    anchored: options.anchor !== undefined,
    persisted: appender !== undefined,
    certificates: certificatesDir !== undefined,
    ...(paths === undefined ? {} : { receiptsPath: paths.receiptsPath }),
    ...(certificatesDir === undefined ? {} : { certificatesPath: certificatesDir }),
    ...(paths === undefined || signer === undefined ? {} : { keyPath: paths.keyPath }),
    flush: async () => {
      await recorder.flush();
      await appender?.flush();
    },
    pack: packOf,
    signSummary: () => chain.signSummary(),
    trustStore: () => OmniKernel.trustStoreOf(signer),
    exportBundle,
  };
  return { handle, recorder, signer, certificatesDir };
  }

/**
 * 解析执行证书目录：`false/undefined` 关闭；`true` 用「回执存档旁 certificates/」或
 * `<workspace>/.omniharness/certificates`；字符串视为显式目录。
 * @param option `receipts.certificates`。
 * @param persist 回执持久化选项。
 * @param workspaceRoot 工作区根。
 * @param issuerId 链身份（仅用于同目录推导）。
 * @returns 绝对目录；关闭时为 undefined。
 */
  private static resolveCertificatesDir(
  option: OmniKernelReceiptOptions['certificates'],
  persist: OmniKernelReceiptOptions['persist'],
  workspaceRoot: string,
  issuerId: string,
): string | undefined {
  if (option === undefined || option === false) return undefined;
  if (typeof option === 'string' && option.trim() !== '') return resolve(option);
  if (persist !== undefined && persist !== false) {
    return join(dirname(ReceiptStore.paths(persist, workspaceRoot, issuerId).receiptsPath), 'certificates');
  }
  return join(workspaceRoot, '.omniharness', 'certificates');
  }

/**
 * 解析签名器：显式注入 > 持久化密钥 > 现场生成；**有签名历史且密钥缺失时拒绝新建密钥**。
 * @param options 回执选项。
 * @param sign 是否签名。
 * @param paths 持久化路径（未持久化时 undefined）。
 * @param hasSignedHistory 既有存档是否含签名回执。
 * @param issuerId 链身份。
 * @returns 签名器；不签名时为 undefined。
 */
  private static async resolveReceiptSigner(
  options: OmniKernelReceiptOptions,
  sign: boolean,
  paths: ReturnType<typeof ReceiptStore.paths> | undefined,
  hasSignedHistory: boolean,
  issuerId: string,
): Promise<ReceiptSigner | undefined> {
  if (!sign) return undefined;
  if (options.signer !== undefined) return options.signer;
  const kid = `${issuerId}-ed25519`;
  if (paths !== undefined) {
    const existing = ReceiptStore.readKey(paths.keyPath);
    if (existing !== undefined) {
      return JoseReceiptSigner.create({ kid, privateKey: existing });
    }
    if (hasSignedHistory) {
      throw new Error(
        `回执存档含签名回执，但签名密钥缺失: ${paths.keyPath}——` +
          '拒绝新建密钥冒充原签发身份（请恢复密钥，或显式注入原 signer）',
      );
    }
    return JoseReceiptSigner.create({ kid, privateKey: ReceiptStore.createKey(paths.keyPath) });
  }
  return JoseReceiptSigner.create({ kid });
  }

/**
 * 自签场景的信任根（自定义 signer 无公开公钥导出面，返回空表——如实不冒充已验签）。
 * @param signer 签名器。
 * @returns `{ [kid]: SPKI PEM }` 或空表。
 */
  private static trustStoreOf(signer: ReceiptSigner | undefined): Readonly<Record<string, string>> {
  return signer instanceof JoseReceiptSigner ? { [signer.kid]: signer.publicSpki() } : {};
  }

/**
 * 会话 id → 安全文件名片段（防路径分隔符/空白注入；空则 `session`）。
 * @param value 会话 id。
 * @returns 文件名片段。
 */
  private static safeFilePart(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._-]+/u, '');
  return cleaned === '' ? 'session' : cleaned;
  }

/**
 * 缺省模型：显式说明这是演示适配器（不静默假装能连真实厂商）。
 * @returns MockModel。
 */
  private static defaultModel(): ModelPort {
  log.warn('embed.model.default_mock', {
    note: '未注入 model：使用 MockModel（零凭据演示）。真实接入请传 ModelPort（如 OpenAiCompatibleModel / AnthropicModel）。',
  });
  return new MockModel();
  }

/**
 * 缺省历史会话发现：文件型存储直接扫目录，让工作台在**重启后**仍能看到过去会话。
 *
 * 非文件型存储（MemoryStorage / 自定义）没有 `location`，返回空列表——不伪造历史。
 * 失败（权限/目录不存在）同样返回空：侧边栏是增强，不是启动条件。
 * @param storage 当前存储端口。
 * @returns 会话 id 列表（排序稳定）。
 */
  private static async discoverStoredSessions(storage: StoragePort): Promise<readonly string[]> {
    // 2026-11-07 审计 P2：优先问后端。sqlite 的 location 是文件路径，旧实现的目录扫描
    // 对它必然失败并静默返回空——工作台重启后丢光历史。
    if (typeof storage.listSessions === 'function') {
      try {
        return await storage.listSessions();
      } catch {
        return [];
      }
    }
    const location = (storage as { location?: unknown }).location;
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
  private static buildFanout(explicit: EventPort | undefined, hub: WorkbenchHub | undefined): EventPort {
  if (hub === undefined) {
    return explicit ?? new SilentEventPort();
  }
  if (explicit === undefined || explicit === hub) {
    return hub;
  }
  return new TeeEventPort([explicit, hub]);
  }



/**
 * 事件 payload 收窄为普通对象（未知类型保持只读访问）。
 * @param value 任意 payload。
 * @returns 记录；非对象时为空对象。
 */
  public static asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
  }

/**
 * 取非空字符串。
 * @param value 任意值。
 * @returns 字符串或 undefined。
 */
  public static stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
  }

/**
 * 参数摘要：SHA-256(JSON)，与 receipts 文档的 `argsDigest` 口径一致。
 * @param value 工具参数。
 * @returns hex 摘要。
 */
  public static digestOf(value: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(value ?? null);
  } catch {
    text = String(value);
  }
  return createHash('sha256').update(text, 'utf8').digest('hex');
  }

/**
 * 异常消息（日志用）。
 * @param error 任意异常。
 * @returns 消息文本。
 */
  public static messageOf(error: unknown): string {
  return ErrorMessage.of(error);
  }
}

/** 回执装配结果：对外句柄 + 内部观察者。 */
interface ReceiptsBundle {
  readonly handle: OmniKernelReceiptsHandle;
  readonly recorder: ActionReceiptRecorder;
  readonly signer: ReceiptSigner | undefined;
  readonly certificatesDir: string | undefined;
}


/**
 * 回执观察者：`tool_call` 记参数摘要，`tool_result` 落对应的签名回执。
 *
 * 为什么用事件流而不是改主循环：事件是**已经过门禁与执行**的事实源（被拒的工具也有配对
 * 事件），观察者不需要知道门禁/沙箱/并行的任何细节；主循环因此零改动、零分支。
 */
class ActionReceiptRecorder {
  /** callId（含会话前缀）→ 该调用的工具名与参数摘要。 */
  private readonly pending = new Map<string, { readonly toolName: string; readonly argsDigest: string }>();
  /** 串行追加队列（回执链要求全序；失败只告警，绝不打断回合）。 */
  private tail: Promise<void> = Promise.resolve();
  /** 首个追加/落盘失败（`flush()` 据此如实 reject，避免「内存有、盘上没有」静默）。 */
  private failure: Error | undefined;
  /** 待配对上限：异常情况下（只落 tool_call 不落 result）不让 map 无界增长。 */
  private static readonly MAX_PENDING = 2_000;

  public constructor(
    private readonly chain: ReceiptChain,
    private readonly toolCalls: boolean,
    private readonly persist?: ((receipt: ActionReceipt) => Promise<void>) | undefined,
  ) {}

  /**
   * 观察一条会话事件。
   * @param event 事件（来自 SessionRecorder 的同步广播）。
   * @returns 无返回值。
   */
  public observe(event: SessionEvent): void {
    if (!this.toolCalls) return;
    if (event.type === 'tool_call') {
      this.rememberCall(event);
      return;
    }
    if (event.type !== 'tool_result') return;
    const payload = OmniKernel.asRecord(event.payload);
    const callId = OmniKernel.stringOf(payload['callId']);
    if (callId === undefined) return;
    const key = `${event.sessionId}\u0000${callId}`;
    const call = this.pending.get(key);
    if (call === undefined) return;
    this.pending.delete(key);
    const ok = payload['ok'] === true;
    this.enqueue({
      sessionId: event.sessionId,
      action: {
        kind: 'tool_call',
        toolName: call.toolName,
        argsDigest: call.argsDigest,
        ok,
      },
    });
  }

  /**
   * 等待队列落链。
   * @returns 队列清空；期间任一追加/落盘失败时 reject（首个失败，调用方可告警/阻断导出）。
   */
  public async flush(): Promise<void> {
    await this.tail;
    if (this.failure !== undefined) throw this.failure;
  }

  /**
   * 记下工具调用的参数摘要。
   * @param event `tool_call` 事件。
   * @returns 无返回值。
   */
  private rememberCall(event: SessionEvent): void {
    const payload = OmniKernel.asRecord(event.payload);
    const callId = OmniKernel.stringOf(payload['callId']);
    const toolName = OmniKernel.stringOf(payload['name']);
    if (callId === undefined || toolName === undefined) return;
    if (this.pending.size >= ActionReceiptRecorder.MAX_PENDING) {
      // 2026-11-07 审计 P1-18：旧实现 `pending.clear()` 把**所有在途**调用摘要整表清空
      // （静默丢配对信息）。改为有界淘汰最旧的 10%，并留下可观测告警。
      const drop = Math.max(1, Math.ceil(ActionReceiptRecorder.MAX_PENDING / 10));
      let removed = 0;
      for (const key of this.pending.keys()) {
        if (removed >= drop) break;
        this.pending.delete(key);
        removed += 1;
      }
      log.warn('receipt.pending.overflow', {
        dropped: removed,
        size: this.pending.size,
        max: ActionReceiptRecorder.MAX_PENDING,
      });
    }
    this.pending.set(`${event.sessionId}\u0000${callId}`, {
      toolName,
      argsDigest: OmniKernel.digestOf(payload['args']),
    });
  }

  /**
   * 串行追加一条回执；失败只告警（审计面不阻断执行面）。
   * @param request 追加请求。
   * @returns 无返回值。
   */
  private enqueue(request: ReceiptAppendRequest): void {
    this.tail = this.tail.then(async () => {
      try {
        const receipt = await this.chain.append(request);
        if (this.persist !== undefined) {
          await this.persist(receipt);
        }
      } catch (error) {
        this.failure ??= error instanceof Error ? error : new Error(String(error));
        log.warn('embed.receipts.append_failed', {
          toolName: request.action.kind === 'tool_call' ? request.action.toolName : request.action.kind,
          error: OmniKernel.messageOf(error),
        });
      }
    });
  }
}

/**
 * 事件端口装饰器：先观察、再转发（观察者异常不影响主流程）。
 */
class ReceiptObservingEventPort implements EventPort {
  public readonly name: string;

  public constructor(
    private readonly inner: EventPort,
    private readonly recorder: ActionReceiptRecorder,
  ) {
    this.name = `receipts:${inner.name}`;
  }

  public emit(event: SessionEvent): void {
    try {
      this.recorder.observe(event);
    } catch (error) {
      log.warn('embed.receipts.observe_failed', { error: OmniKernel.messageOf(error) });
    }
    this.inner.emit(event);
  }

  public async flush(): Promise<void> {
    await this.recorder.flush();
    await this.inner.flush?.();
  }
}

/**
 * 事件端口扇出：按注册顺序转发，单个端口异常不影响其余端口。
 */
class TeeEventPort implements EventPort {
  public readonly name = 'tee';

  public constructor(private readonly ports: readonly EventPort[]) {}

  public emit(event: SessionEvent): void {
    for (const port of this.ports) {
      try {
        port.emit(event);
      } catch (error) {
        log.warn('embed.events.emit_failed', { port: port.name, error: OmniKernel.messageOf(error) });
      }
    }
  }

  public async flush(): Promise<void> {
    for (const port of this.ports) {
      try {
        await port.flush?.();
      } catch (error) {
        log.warn('embed.events.flush_failed', { port: port.name, error: OmniKernel.messageOf(error) });
      }
    }
  }
}

