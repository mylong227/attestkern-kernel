import type { IncomingMessage, Server } from "node:http";
import type { RpcRequest } from "../../../contracts/ports/server/rpcRequest.ts";
import type { RpcMessage } from '../../../contracts/server/jsonRpc.ts';
import { LoopbackHost } from '../../../foundation/loopbackHost.ts';
import type { HeaderFailure } from "../mcpHttpSupport/headerFailure.ts";
import type { McpHttpListenAddress } from "../mcpHttpSupport/mcpHttpListenAddress.ts";
import type { McpHttpServerConfig } from "../mcpHttpSupport/mcpHttpServerConfig.ts";
import type { NormalizedHttpConfig } from "../mcpHttpSupport/normalizedHttpConfig.ts";
import { McpProtocol } from "../mcpProtocol.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/** MCP Streamable HTTP 协议辅助（纯静态领域类：配置归一化/信封归一化/头校验/CORS 的唯一实现）。 */
export class McpHttp {
  private static readonly nameFields = new Map<string, string>([
    [McpProtocol.METHOD_TOOLS_CALL, 'name'],
    [McpProtocol.METHOD_PROMPTS_GET, 'name'],
    [McpProtocol.METHOD_RESOURCES_READ, 'uri'],
    [McpProtocol.METHOD_TASKS_GET, 'taskId'],
    [McpProtocol.METHOD_TASKS_UPDATE, 'taskId'],
    [McpProtocol.METHOD_TASKS_CANCEL, 'taskId'],
  ]);
  // 纯静态类：全部入口均为 static，任何路径都不会实例化，构造器体运行期不可达。
  /* v8 ignore next 1 */
  private constructor() {}

  /** 默认 MCP 端点路径。 */
  private static readonly DEFAULT_PATH = '/mcp';
  /** 默认请求体上限（1 MiB）。 */
  private static readonly DEFAULT_BODY_LIMIT_BYTES = 1024 * 1024;
  /** 默认读取请求体超时（毫秒）。 */
  private static readonly DEFAULT_READ_TIMEOUT_MS = 10_000;

  /**
   * CORS 来源哨兵值（默认）：**仅回环 Origin 回显**。
   *
   * 2026-10-27 审计收口：默认 `*` 让任意网页都能跨源读取本端点响应（本端点能驱动
   * agent 工具 ⇒ 等于把本机执行面暴露给互联网内容）。改为「回环回显」后，本机开发页
   * （localhost:5173 等）照常跨源，外部页面拿不到任何跨源许可；需要开放给已知远端页面时
   * 显式配 `corsOrigin`（精确 origin 或 `'*'` 自担风险）。
   */
  public static readonly CORS_ORIGIN_LOOPBACK_ECHO = 'loopback';

  /** 是否普通对象（排除 null/数组）。 */
  private static isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  /**
   * 取单个请求头文本（多值取第一个；缺失/空串返回 undefined）。
   * @param request 入站请求。
   * @param name 小写头名。
   * @returns 去空白后的头值。
   */
  public static headerText(request: Pick<IncomingMessage, 'headers'>, name: string): string | undefined {
    const raw = request.headers[name];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }

  /**
   * 归一化并校验配置（fail-fast：非法 host/port/path 在构造期即抛错）。
   * @param config 原始配置。
   * @returns 归一化配置。
   * @throws Error host/port/path/上限非法时抛出。
   */
  public static normalizeHttpConfig(config: McpHttpServerConfig): NormalizedHttpConfig {
    if (config.host.trim() === '') throw new AttestError(ErrorCode.INVALID_ARGUMENT, `McpHttpServer 需要非空 host`);
    if (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `McpHttpServer 端口必须是 0..65535 的整数（当前 ${String(config.port)}）`);
    }
    const path = config.path ?? McpHttp.DEFAULT_PATH;
    if (!path.startsWith('/')) throw new AttestError(ErrorCode.INVALID_ARGUMENT, `McpHttpServer 路径必须以 / 开头（当前 ${String(path)}）`);
    const bodyLimitBytes = config.bodyLimitBytes ?? McpHttp.DEFAULT_BODY_LIMIT_BYTES;
    if (!Number.isInteger(bodyLimitBytes) || bodyLimitBytes < 1) {
      throw new AttestError(ErrorCode.LIMIT_EXCEEDED, `McpHttpServer bodyLimitBytes 必须是正整数`);
    }
    const readTimeoutMs = config.readTimeoutMs ?? McpHttp.DEFAULT_READ_TIMEOUT_MS;
    if (!Number.isInteger(readTimeoutMs) || readTimeoutMs < 1) {
      throw new AttestError(ErrorCode.TIMEOUT, `McpHttpServer readTimeoutMs 必须是正整数`);
    }
    const corsOrigin = config.corsOrigin ?? McpHttp.CORS_ORIGIN_LOOPBACK_ECHO;
    if (corsOrigin.trim() === '') throw new AttestError(ErrorCode.INTERNAL_ERROR, `McpHttpServer corsOrigin 不能为空`);
    return {
      host: config.host,
      port: config.port,
      path: path.length > 1 ? path.replace(/\/+$/u, '') : path,
      bodyLimitBytes,
      readTimeoutMs,
      corsOrigin,
      token: (config.token ?? '').trim(),
    };
  }

  /**
   * 路径匹配（精确匹配，容忍一个尾斜杠）。
   * @param pathname 请求路径。
   * @param configured 配置路径。
   * @returns 命中为 true。
   */
  public static matchesHttpPath(pathname: string, configured: string): boolean {
    if (configured === '/') return pathname === '/';
    return pathname === configured || pathname === `${configured}/`;
  }

  /**
   * `Content-Type` 是否 `application/json`（允许 charset 等参数）。
   * @param value 头值。
   * @returns 是 JSON 为 true。
   */
  public static isJsonContentType(value: string | undefined): boolean {
    if (value === undefined) return false;
    return McpHttp.mediaOf(value) === 'application/json';
  }

  /**
   * `Accept` 是否允许指定媒体类型（支持 `* / *`；JSON 额外接受 `application/*`）。
   * @param header `Accept` 头（缺省视为接受）。
   * @param mediaType 目标媒体类型。
   * @returns 允许为 true。
   */
  public static acceptsMediaType(header: string | undefined, mediaType: string): boolean {
    if (header === undefined) return true;
    return header.split(',').some((part) => {
      const media = McpHttp.mediaOf(part);
      if (media === '*/*' || media === mediaType) return true;
      return mediaType === 'application/json' && media === 'application/*';
    });
  }

  /**
   * 取媒体类型头里 `;` 之前的类型段（去空白、小写）。
   * @param header `Content-Type` / 单段 `Accept` 头值。
   * @returns 归一化后的媒体类型（无参数时为整段）。
   */
  private static mediaOf(header: string): string {
    const separatorAt = header.indexOf(';');
    const media = separatorAt < 0 ? header : header.slice(0, separatorAt);
    return media.trim().toLowerCase();
  }

  /**
   * 从请求 `_meta` 取协议版本（仅接受非空字符串）。
   * @param message 入站消息。
   * @returns 版本；缺省/形状非法为 undefined。
   */
  public static metaVersionOf(message: RpcMessage): string | undefined {
    if (!('method' in message)) return undefined;
    const params = message.params;
    if (!McpHttp.isRecord(params)) return undefined;
    const meta = params['_meta'];
    if (!McpHttp.isRecord(meta)) return undefined;
    const version = meta[McpProtocol.META_PROTOCOL_VERSION];
    return typeof version === 'string' && version !== '' ? version : undefined;
  }

  /**
   * 内部流键前缀：服务端自己登记的 SSE 流键以它开头；**客户端 id 不得占用**。
   *
   * 2026-12-12 CR2 H6：内部键与客户端 id 共用同一个流表，若两者可碰撞，
   * 客户端可用可预测 id 覆盖别人的响应写入器（跨客户端响应串线）。
   */
  public static readonly INTERNAL_STREAM_PREFIX = '@srv-';

  /**
   * 归一化单条入站消息（必须是 JSON-RPC 请求或通知）。
   * @param value 已解析的 JSON 值。
   * @returns 规范化消息；形状非法为 undefined。
   */
  private static normalizeMessage(value: unknown): RpcMessage | undefined {
    if (!McpHttp.isRecord(value)) return undefined;
    if (value['jsonrpc'] !== '2.0') return undefined;
    const method = value['method'];
    if (typeof method !== 'string' || method === '') return undefined;
    const rawParams = value['params'];
    if (rawParams !== undefined && rawParams !== null && !McpHttp.isRecord(rawParams)) return undefined;
    const params = McpHttp.isRecord(rawParams) ? rawParams : undefined;
    const id = value['id'];
    if (id === undefined) {
      return params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params };
    }
    if (typeof id !== 'number' && typeof id !== 'string') return undefined;
    // 2026-12-12 CR2 H6：内部流键域保留给服务端，客户端 id 命中即按非法消息拒绝。
    if (typeof id === 'string' && id.startsWith(McpHttp.INTERNAL_STREAM_PREFIX)) return undefined;
    return params === undefined
      ? { jsonrpc: '2.0', id, method }
      : { jsonrpc: '2.0', id, method, params };
  }

  /**
   * 归一化请求体（单条对象或非空批量数组）。
   * @param parsed 已解析的 JSON 值。
   * @returns 消息列表；非法为 undefined。
   */
  public static normalizeHttpMessages(parsed: unknown): readonly RpcMessage[] | undefined {
    if (Array.isArray(parsed)) {
      if (parsed.length === 0) return undefined;
      const messages: RpcMessage[] = [];
      for (const item of parsed) {
        const message = McpHttp.normalizeMessage(item);
        if (message === undefined) return undefined;
        messages.push(message);
      }
      return messages;
    }
    const single = McpHttp.normalizeMessage(parsed);
    return single === undefined ? undefined : [single];
  }

  /**
   * 校验 HTTP 头与请求体的一致性（2026-07-28 的 `Mcp-Method` / `Mcp-Name` / 版本头）。
   *
   * 批量请求无法用单个 `Mcp-Method` 表达多方法：此时头可缺省，但**出现即必须全部一致**。
   * @param request 入站请求。
   * @param messages 归一化消息。
   * @param batch 是否批量请求。
   * @returns 失败描述；一致时为 undefined。
   */
  public static headerMismatchOf(
    request: Pick<IncomingMessage, 'headers'>,
    messages: readonly RpcMessage[],
    batch: boolean,
  ): HeaderFailure | undefined {
    const versionHeader = McpHttp.headerText(request, 'mcp-protocol-version');
    const methodHeader = McpHttp.headerText(request, 'mcp-method');
    const nameHeader = McpHttp.headerText(request, 'mcp-name');
    const versions = new Set<string>();
    for (const message of messages) {
      const version = McpHttp.metaVersionOf(message);
      if (version !== undefined) versions.add(version);
    }
    if (versions.size > 0) {
      if (versionHeader === undefined) {
        return {
          code: McpProtocol.ERROR_HEADER_MISMATCH,
          message: `现代（2026-07-28）请求必须携带 MCP-Protocol-Version 头`,
        };
      }
      for (const version of versions) {
        if (version !== versionHeader) {
          return {
            code: McpProtocol.ERROR_HEADER_MISMATCH,
            message: `MCP-Protocol-Version 头与请求 _meta 不一致：头=${String(versionHeader)}，_meta=${String(version)}`,
          };
        }
      }
    } else if (
      versionHeader !== undefined &&
      !McpProtocol.SUPPORTED_VERSIONS.includes(versionHeader)
    ) {
      return {
        code: McpProtocol.ERROR_UNSUPPORTED_PROTOCOL_VERSION,
        message: `不支持的 MCP-Protocol-Version 头：${String(versionHeader)}`,
        data: { supported: [...McpProtocol.SUPPORTED_VERSIONS], requested: versionHeader },
      };
    }
    for (const message of messages) {
      if (!('method' in message)) continue;
      const modern = McpHttp.metaVersionOf(message) !== undefined;
      if (methodHeader !== undefined && methodHeader !== message.method) {
        return {
          code: McpProtocol.ERROR_HEADER_MISMATCH,
          message: `Mcp-Method 头与请求 method 不一致：头=${String(methodHeader)}，method=${String(message.method)}`,
        };
      }
      if (modern && !batch && methodHeader === undefined) {
        return {
          code: McpProtocol.ERROR_HEADER_MISMATCH,
          message: `现代请求必须携带 Mcp-Method 头（method=${String(message.method)}）`,
        };
      }
      const nameField = McpHttp.nameFields.get(message.method);
      if (nameField === undefined) {
        if (nameHeader !== undefined) {
          return {
            code: McpProtocol.ERROR_HEADER_MISMATCH,
            message: `该方法不接受 Mcp-Name 头（method=${String(message.method)}）`,
          };
        }
        continue;
      }
      const params = message.params;
      const name = McpHttp.isRecord(params) ? params[nameField] : undefined;
      if (nameHeader !== undefined && nameHeader !== name) {
        return {
          code: McpProtocol.ERROR_HEADER_MISMATCH,
          message: `Mcp-Name 头与 ${String(message.method)} 的 ${nameField} 不一致：头=${String(nameHeader)}，name=${String(name)}`,
        };
      }
      if (modern && !batch && nameHeader === undefined) {
        return {
          code: McpProtocol.ERROR_HEADER_MISMATCH,
          message: `现代 ${String(message.method)} 请求必须携带 Mcp-Name 头`,
        };
      }
    }
    return undefined;
  }

  /**
   * 把响应消息映射为 HTTP 状态码（头/版本类错误按传输层语义回 400，其余 JSON-RPC 错误仍 200）。
   * @param message 单条响应。
   * @returns HTTP 状态码。
   */
  public static statusOfRpcMessage(message: RpcMessage): number {
    if ('method' in message) return 200;
    const error = message.error;
    if (error === undefined) return 200;
    if (error.code === McpProtocol.ERROR_METHOD_NOT_FOUND) return 404;
    if (
      error.code === McpProtocol.ERROR_INVALID_PARAMS ||
      error.code === McpProtocol.ERROR_HEADER_MISMATCH ||
      error.code === McpProtocol.ERROR_MISSING_CLIENT_CAPABILITY ||
      error.code === McpProtocol.ERROR_UNSUPPORTED_PROTOCOL_VERSION
    ) {
      return 400;
    }
    return 200;
  }

  /** 取 Origin 的主机名（非法 URL 返回原文，交给回环判断兜底为 false）。 */
  private static hostOf(origin: string): string {
    try {
      return new URL(origin).hostname;
    } catch {
      return origin;
    }
  }

  /**
   * CORS 响应头（预检与普通响应共用；`Vary: Origin` 恒写，其余头按来源策略）。
   * @param origin 配置的来源策略（`loopback` 哨兵 / `*` / 精确 origin）。
   * @param requestOrigin 请求的 Origin 头（无/非法 = 非浏览器客户端）。
   * @returns 头名 → 头值（无跨源许可时只含 Vary）。
   */
  private static corsHeadersFor(
    origin: string,
    requestOrigin: string | undefined,
  ): Readonly<Record<string, string>> {
    const headers: Record<string, string> = { Vary: 'Origin' };
    let allowed: string | undefined;
    if (origin === '*') {
      allowed = '*';
    } else if (origin === McpHttp.CORS_ORIGIN_LOOPBACK_ECHO) {
      if (requestOrigin !== undefined && LoopbackHost.isLoopback(McpHttp.hostOf(requestOrigin))) {
        allowed = requestOrigin;
      }
    } else if (requestOrigin !== undefined && requestOrigin === origin) {
      allowed = requestOrigin;
    }
    if (allowed === undefined) return headers;
    return {
      ...headers,
      'Access-Control-Allow-Origin': allowed,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers':
        'Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id, Mcp-Task',
      'Access-Control-Expose-Headers': 'MCP-Protocol-Version, Mcp-Session-Id',
      'Access-Control-Max-Age': '86400',
    };
  }

  /**
   * 把 CORS 头写入响应（`loopback` 哨兵策略按请求 Origin 决定是否回显）。
   * @param response 响应对象（只要求 `setHeader`）。
   * @param origin 配置的来源策略。
   * @param requestOrigin 请求的 Origin 头。
   * @returns 无返回值。
   */
  public static applyCorsHeaders(
    response: { setHeader(name: string, value: string): void },
    origin: string,
    requestOrigin: string | undefined,
  ): void {
    for (const [name, value] of Object.entries(McpHttp.corsHeadersFor(origin, requestOrigin))) {
      response.setHeader(name, value);
    }
  }

  /**
   * 把监听错误包装成可行动消息（端口占用 / 权限 / 地址不可用各给一条处置建议）。
   * @param config 归一化配置。
   * @param error 原始错误。
   * @returns 带建议的错误。
   */
  public static listenFailureOf(config: NormalizedHttpConfig, error: unknown): Error {
    const cause = error instanceof Error ? error : new Error(String(error));
    const code = (cause as NodeJS.ErrnoException).code;
    let hint = `检查 host/port 与防火墙设置`;
    if (code === 'EADDRINUSE') {
      hint = `端口 ${String(config.port)} 已被占用：换一个 --mcp-http-port，或先释放该端口`;
    } else if (code === 'EACCES') {
      hint = `端口权限不足：改用 1024 以上端口，或以具备绑定权限的账户运行`;
    } else if (code === 'EADDRNOTAVAIL' || code === 'ENOTFOUND') {
      hint = `主机地址不可用：检查 --mcp-http-host（当前 ${String(config.host)}）`;
    }
    return new Error(
      `MCP Streamable HTTP 监听失败（${String(config.host)}:${String(config.port)}）：${String(cause.message)}。${String(hint)}`,
    );
  }

  /**
   * 读取 node:http 实际监听地址（端口 0 时取内核分配的真实端口）。
   * @param server HTTP 服务器。
   * @param host 配置的绑定主机。
   * @returns 监听地址。
   * @throws 地址为 pipe/未监听时抛出。
   */
  public static listenAddressOf(server: Pick<Server, 'address'>, host: string): McpHttpListenAddress {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new AttestError(ErrorCode.NOT_READY, `MCP HTTP 服务器未监听 TCP 端口（address 为空或为 pipe 路径）`);
    }
    return { host, port: address.port };
  }

  /**
   * 判断是否为 `subscriptions/listen` 请求（带 id）。
   * @param message 入站消息。
   * @returns 是 listen 请求为 true。
   */
  public static isListenRequest(message: RpcMessage): message is RpcRequest {
    return (
      'method' in message &&
      'id' in message &&
      message.method === McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN
    );
  }
}
