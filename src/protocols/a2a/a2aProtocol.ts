/**
 * A2A v1.0 对齐（RESEARCH-A 次线 R6）——方法名映射 / 版本协商 / 租户路由。
 *
 * 背景与边界（诚实登记）：2026-11-04 的 `refactor(a2a)!` 删除了整个 protocols/a2a 树
 * ——旧实现是 **v0.3 线格式冒充 v1.0**（私有 RPC + WS + 自签卡），规格不符全部拆除。
 * 本文件不是恢复旧树：只落 v1.0 真实差异点的**纯数据面**，不含传输层与客户端——
 * 有外部消费者再按 v1.0 规格重建完整客户端（删除 commit 的原文承诺）。
 *
 * v1.0 差异（对照 a2a-protocol.org，2026-12 口径）：
 *  - 方法重命名：`tasks/send` → `message/send`；
 *  - AgentCard 由 **JWS 签名**承载（见 {@link A2aCardVerifier}），信任锚是公钥；
 *  - 多租户：请求可携带 `tenant`，缺省/越权口径见 {@link A2aProtocol.routeTenant}；
 *  - 版本协商：`A2A-Version` 头（白名单收窄）。
 */
export class A2aProtocol {
  /** v1.0 支持的协议版本（白名单；`A2A-Version` 头取值必须命中其一）。 */
  public static readonly SUPPORTED_VERSIONS: readonly string[] = ['1.0'];
  /** 缺省租户名（请求未声明 tenant 时按此路由）。 */
  public static readonly DEFAULT_TENANT = 'default';

  /** v0.3 → v1.0 的方法重命名映射。 */
  private static readonly METHOD_RENAMES: Readonly<Record<string, string>> = {
    'tasks/send': 'message/send',
  };

  /** v1.0 已知方法（白名单；不在名单内的方法名一律拒）。 */
  private static readonly KNOWN_METHODS: ReadonlySet<string> = new Set([
    'message/send',
    'message/stream',
    'tasks/get',
    'tasks/cancel',
    'tasks/pushNotificationConfig/set',
    'tasks/pushNotificationConfig/get',
    'agent/authenticatedExtendedCard',
  ]);

  private constructor() {}

  /**
   * 方法名归一化：v0.3 旧名映射到 v1.0；未知方法返回 undefined（调用方 fail-closed 拒绝）。
   * @param method 线上收到的方法名。
   * @returns v1.0 规范名；未知方法 undefined。
   */
  public static normalizeMethod(method: string): string | undefined {
    const canonical = A2aProtocol.METHOD_RENAMES[method] ?? method;
    return A2aProtocol.KNOWN_METHODS.has(canonical) ? canonical : undefined;
  }

  /**
   * 校验 `A2A-Version` 头：缺失视为 1.0（向后兼容），显式值必须在白名单内。
   * @param header 请求头值（可 undefined）。
   * @returns 归一化版本；不支持时 undefined。
   */
  public static negotiateVersion(header: string | undefined): string | undefined {
    const version = header === undefined || header.trim() === '' ? '1.0' : header.trim();
    return A2aProtocol.SUPPORTED_VERSIONS.includes(version) ? version : undefined;
  }

  /**
   * 租户路由校验（fail-closed）：配置了允许租户清单时，请求 `tenant` 必须命中；
   * 未配置清单 = 单租户部署，仅接受缺省租户（防未知租户借道）。
   * @param tenant 请求声明的租户（可 undefined = 缺省租户）。
   * @param allowed 允许的租户清单（可 undefined = 未配置多租户）。
   * @returns 合法返回归一化租户；越权返回 undefined。
   */
  public static routeTenant(tenant: string | undefined, allowed: readonly string[] | undefined): string | undefined {
    const requested = tenant === undefined || tenant.trim() === '' ? A2aProtocol.DEFAULT_TENANT : tenant.trim();
    if (allowed === undefined) {
      return requested === A2aProtocol.DEFAULT_TENANT ? requested : undefined;
    }
    return allowed.includes(requested) ? requested : undefined;
  }
}

/** A2A v1.0 AgentCard（JWS 承载体的 payload 面；与 a2a-protocol.org v1.0 对齐的最小子集）。 */
export interface A2aAgentCard {
  /** 卡协议版本（应为 '1.0'）。 */
  readonly protocolVersion: string;
  /** 代理名。 */
  readonly name: string;
  /** 服务端点 URL。 */
  readonly url: string;
  /** 能力声明（streaming / pushNotifications 的最小子集）。 */
  readonly capabilities: { readonly streaming?: boolean; readonly pushNotifications?: boolean };
  /** 缺省输入输出模式（如 'text'）。 */
  readonly defaultInputModes: readonly string[];
  readonly defaultOutputModes: readonly string[];
}
