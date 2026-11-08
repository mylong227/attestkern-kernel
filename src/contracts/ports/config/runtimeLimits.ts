/**
 * 运维限制（**超时 / 连接数 / 体积上限**）的配置契约。
 *
 * 只声明数据形状；解析 / 校验 / fail-closed 语义在 `kernel/util/runtimeLimits.ts`
 * （`RuntimeLimits.resolve`：配置 > 环境变量 > `defaults/limits.json` 出厂值）。
 * 放进 contracts 的原因：`OmniHarnessConfig.limits` 是公开配置面的一部分，
 * 契约层不得反向引用内核（依赖规则 1）。
 */

/** HTTP 主服务限制（`limits.http`）。 */
export interface HttpLimits {
  /** 收齐完整 HTTP 头的时限（毫秒）。 */
  readonly headersTimeoutMs: number;
  /** 收齐整段请求的时限（毫秒；SSE 响应阶段不受约束）。 */
  readonly requestTimeoutMs: number;
  /** 并发连接上限（个）。 */
  readonly maxConnections: number;
  /** 请求体总量上限（字节）。 */
  readonly maxBodyBytes: number;
  /** 静态资源缓存条数上限。 */
  readonly staticCacheMaxEntries: number;
  /** 静态资源缓存总字节上限。 */
  readonly staticCacheMaxBytes: number;
}

/** 工作区网页预览源限制（`limits.preview`）。 */
export interface PreviewLimits {
  /** 收头时限（毫秒）。 */
  readonly headersTimeoutMs: number;
  /** 整段请求时限（毫秒）。 */
  readonly requestTimeoutMs: number;
  /** 并发连接上限（个）。 */
  readonly maxConnections: number;
}


/** 工具族缺省限额（`limits.tools`）。 */
export interface ToolsLimits {
  /** `web_fetch` 的缺省抓取超时（毫秒；调用参数仍可逐次覆盖）。 */
  readonly webFetchTimeoutMs: number;
  /** `web_fetch` 的缺省响应体字节上限（调用参数仍可逐次覆盖）。 */
  readonly webFetchMaxBytes: number;
  /** 前台 shell 并发上限（`FairSessionScheduler` 总槽位）。 */
  readonly shellConcurrency: number;
  /** 单会话 shell 排队上限。 */
  readonly shellQueuePerSession: number;
  /** 全部会话 shell 排队总上限。 */
  readonly shellQueueTotal: number;
}

/** 维护巡检与保留策略（`limits.maintenance`）。 */
export interface MaintenanceLimits {
  /** 会话保留：永远保留最新的 N 组（配置段最低 1）。 */
  readonly keepNewest: number;
  /** 会话保留：超过该天数可删。 */
  readonly maxAgeDays: number;
  /** 会话存档总量上限（字节，超出按最旧淘汰）。 */
  readonly maxBytes: number;
  /** 临时目录清扫年龄阈值（毫秒）。 */
  readonly tmpOlderThanMs: number;
  /** serve 周期巡检间隔（小时）。 */
  readonly intervalHours: number;
}

/** LSP 代码导航限额（`limits.lsp`）。 */
export interface LspLimits {
  /** 单次 LSP 请求的等待超时（毫秒）。 */
  readonly requestTimeoutMs: number;
  /** 等待 `publishDiagnostics` 推送的超时（毫秒）。 */
  readonly diagnosticsTimeoutMs: number;
}

/** 媒体抽帧限额（`limits.media`）。 */
export interface MediaLimits {
  /** 媒体进程（ffmpeg/ffprobe）并发上限；裸 spawn 无上限，多 agent 并发抽视频会拉满 CPU。 */
  readonly processConcurrency: number;
}

/** 浏览器（CDP / Playwright）限额（`limits.browser`）。 */
export interface BrowserLimits {
  /** Playwright 动作（click/fill/wait_for 等）的缺省超时（毫秒）。 */
  readonly actionTimeoutMs: number;
  /** 页面加载等待超时（毫秒）。 */
  readonly loadTimeoutMs: number;
  /** 单条 CDP 命令超时（毫秒）。 */
  readonly commandTimeoutMs: number;
  /** CDP WebSocket 建连超时（毫秒）。 */
  readonly connectTimeoutMs: number;
  /** 等浏览器 DevTools 端点就绪的启动超时（毫秒）。 */
  readonly launchTimeoutMs: number;
  /** 浏览器可用性探测超时（毫秒）。 */
  readonly probeTimeoutMs: number;
  /** `browser_screenshot` / `browser_act` 的空闲自动关闭定时器（毫秒）。 */
  readonly idleCloseMs: number;
}

/** `omniharness.json` 的 `limits` 段（逐项可选：写了哪项就覆盖哪项）。 */
export interface RuntimeLimitsConfig {
  readonly http?: Partial<HttpLimits> | undefined;
  readonly preview?: Partial<PreviewLimits> | undefined;
  readonly tools?: Partial<ToolsLimits> | undefined;
  readonly browser?: Partial<BrowserLimits> | undefined;
  readonly lsp?: Partial<LspLimits> | undefined;
  readonly media?: Partial<MediaLimits> | undefined;
  readonly maintenance?: Partial<MaintenanceLimits> | undefined;
}

/** 解析后的完整限制表（每段每项都有值）。 */
export interface ResolvedRuntimeLimits {
  readonly http: HttpLimits;
  readonly preview: PreviewLimits;
  readonly tools: ToolsLimits;
  readonly browser: BrowserLimits;
  readonly lsp: LspLimits;
  readonly media: MediaLimits;
  readonly maintenance: MaintenanceLimits;
}
