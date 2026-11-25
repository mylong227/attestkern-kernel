import type { OmniHarnessConfig } from '../../contracts/ports/config/omniHarnessConfig.ts';
import type { ResolvedConfig } from '../../contracts/ports/config/resolvedConfig.ts';
import type { ProviderPresetConfig } from '../../contracts/ports/config/providerPresetConfig.ts';
import type { OmniHarnessRuntime } from '../../contracts/ports/composition/omniHarnessRuntime.ts';
import type { ModelPort } from '../../contracts/ports/model/model.ts';
import type { StoragePort } from '../../contracts/ports/memory/storage.ts';
import type { EventPort } from '../../contracts/ports/runtime/eventPort.ts';
import type { ApprovalPort } from '../../contracts/ports/runtime/approval.ts';
import type { SandboxPort } from '../../contracts/ports/runtime/sandbox.ts';
import type { RuntimeTelemetryPort } from '../../contracts/ports/runtime/runtimeTelemetry.ts';
import type { McpServerConfig } from '../../contracts/ports/mcp/mcpServerConfig.ts';
import type { WorkbenchSessionAuthorizer } from '../workbench/workbenchSessionAuthorizer.ts';
import type { McpConnectorPort } from '../../contracts/ports/mcp/mcpConnectorPort.ts';
import type { AuditPack } from '../../contracts/ports/receipts/auditPack.ts';
import type { SignedAuditBundle } from '../receipts/auditBundle.ts';
import type { SignedDisclosurePack } from '../../contracts/ports/receipts/disclosurePack.ts';
import type { AnchorPort } from '../../contracts/ports/receipts/anchorPort.ts';
import type { SignedReceiptSummary } from '../../contracts/ports/receipts/receiptSummary.ts';
import type { AatRecord, AatVerdict } from '../../contracts/ports/receipts/aat.ts';
import type { ReceiptChain, ReceiptSigner } from '../receipts/receiptChain.ts';
import type { ReceiptPersistOptions } from './receiptPersistence.ts';
import type { WorkbenchHub } from '../workbench/workbenchHub.ts';
import type { WorkbenchServer } from '../workbench/workbenchServer.ts';
import type { McpServersBridge } from '../adapters/mcp/mcpServersBridge.ts';
import type { McpHttpAssembly } from '../adapters/mcp/mcpHttpAssembly.ts';
import type { Agent } from '../core/agent.ts';

/** 工作台选项（缺省回环 + 内核分配端口）。 */
export interface OmniKernelWorkbenchOptions {
  readonly authorizeSession?: WorkbenchSessionAuthorizer | undefined;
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
  /** 自包含 HTML 时间线（M58，可选）：`options.timeline === true` 时生成（与机器 JSON 同源）。 */
  readonly timelineHtml?: string | undefined;
  /** 时间线落盘路径（`timeline.html`；timelineHtml 在位时同时写盘）。 */
  readonly timelinePath?: string | undefined;
}

/** exportAuditBundle 的导出选项（M58）。 */
export interface AuditBundleExportOptions {
  /** 生成自包含 HTML 时间线（timeline.html；默认不生成——审计包体积敏感时保持关闭）。 */
  readonly timeline?: boolean | undefined;
}

/**
 * `close()` 的收口选项（M116）。
 *
 * close 的契约是「尽力收尾」而非「无限等挂死回合」：先取消在跑回合，再**有界等待**
 * 回合收尾（cancelled 回合把尾部事件/回执落完），超时落 warn 继续收口——挂死工具
 * 由工具看门狗兜底，close 不设第二套长等待。
 */
export interface OmniKernelCloseOptions {
  /**
   * drain 有界等待上限（毫秒，缺省 10,000）：超过即落 `embed.close.drain_timeout` warn
   * 并继续收口（在跑回合的收尾不再被等待）。
   */
  readonly drainTimeoutMs?: number | undefined;
}

/** 披露选择：只交某会话的哪些事件（下标 0 起）。 */
export interface OmniKernelDisclosureSelection {
  readonly sessionId: string;
  readonly indices: readonly number[];
}

/** AAT 导出结果（单会话离线审计证据）。 */
export interface OmniKernelAatBundle {
  readonly directory: string;
  readonly aatPath: string;
  readonly digestPath: string;
  /** `JCS({schemaVersion,sessionId,records,sessionHash})` 的 SHA-256。 */
  readonly digest: string;
  readonly records: readonly AatRecord[];
  readonly sessionHash: string;
  readonly verdict: AatVerdict;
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
 * `OmniKernel.create()` 入参。
 *
 * 顶层字段是高频旋钮；其余全部经 `config`（`Partial<OmniHarnessConfig>`）透传——
 * 这样新增内核能力时**不需要同步改本接口**，也就不会出现「字段声明了但装配没接」。
 */
export interface OmniKernelInput {
  /** 工作区根（缺省 `process.cwd()`；工具工作区 + 沙箱白名单根）。 */
  readonly workspaceRoot?: string | undefined;
  /**
   * 模型端口（缺省 `MockModel`；真实宿主必须显式给）。
   *
   * M115 起接受**字符串快捷**：`'厂商id'`（预设缺省模型）或 `'厂商id:模型名'`（覆盖模型，
   * 模型名可含冒号——按第一个冒号切分）。解析链：`defaults/providers.json` 预设 →
   * env `<厂商id大写>_API_KEY`（需钥厂商缺 env 即 fail-closed 报错点名）→
   * `modelAdapterRegistry` 构造。自定义网关 / 细粒度参数仍传 `ModelPort` 实例。
   */
  readonly model?: ModelPort | string | undefined;
  /** 厂商预设覆盖（`omniharness.json` 的 `providerPresets` 同形；同 id 整条替换，新 id 追加）。 */
  readonly providerPresets?: readonly ProviderPresetConfig[] | undefined;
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
  /** 语义召回诚实标记（M61）：requested=配置/env 请求；active=嵌入端口实际在位。requested&&!active ⇒ SEMANTIC_RECALL_DEGRADED（BM25-only 降档）。 */
  readonly semanticRecall: { readonly requested: boolean; readonly active: boolean };
  /** (M23) 媒体抽帧栈（view_image / view_media 的地基，恒装配）。 */
  readonly mediaStack: boolean;
  /** (M23) 插件体系切片（`plugin.enabled` 门控）。 */
  readonly pluginStack: boolean;
  /** (M23) 统一资产协议切片（`capability.enabled` 门控）。 */
  readonly capabilityStack: boolean;
  readonly evolution: boolean;
  readonly native: boolean;
  readonly telemetry: boolean;
  /**
   * 安全姿势（如实报告「哪些护栏开、哪些关」，不把配置误读成已隔离）。
   *
   * `approval` / `sandbox` 是端口名（`auto` / `deny` / `PolicySandbox` 等），
   * 不是安全等级承诺；`rbac` / `selfVerify` 只表示是否启用。
   */
  readonly securityPosture: {
    readonly promptInjectionGuard: 'off' | 'shadow' | 'enforce';
    readonly provenanceGuard: 'off' | 'shadow' | 'enforce';
    readonly intentPolicy: 'off' | 'shadow' | 'enforce';
    readonly ctaMode: 'off' | 'shadow' | 'enforce';
    /** 校准自主性（M45）：'on' = 共形放权装饰器已装配（统计保证见 ConformalRiskCalibrator）。 */
    readonly calibratedAutonomy: 'off' | 'on';
    readonly approval: string;
    readonly sandbox: string;
    readonly rbac: boolean;
    readonly selfVerify: boolean;
    readonly receiptsSigned: boolean;
  };
}
/** 构造已装配句柄所需的部件（由装配器交给构造函数，避免类反向依赖装配器）。 */
export interface OmniKernelParts {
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
}
