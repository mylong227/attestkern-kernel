import { timingSafeEqual } from 'node:crypto';

/** A2A 1.0 的方法、版本及宿主租户准入；不接受旧协议线格式。 */
export class A2aProtocol {
  /** 当前唯一支持的官方协议版本。 */
  public static readonly SUPPORTED_VERSIONS: readonly string[] = ['1.0'];
  /** 未声明租户时使用的内部隔离键。 */
  public static readonly DEFAULT_TENANT = 'default';
  private static readonly KNOWN_METHODS: ReadonlySet<string> = new Set([
    'SendMessage', 'SendStreamingMessage', 'GetTask', 'ListTasks', 'CancelTask',
    'SubscribeToTask', 'CreateTaskPushNotificationConfig', 'GetTaskPushNotificationConfig',
    'ListTaskPushNotificationConfigs', 'DeleteTaskPushNotificationConfig', 'GetExtendedAgentCard',
  ]);

  private constructor() {}

  /** 可识别的方法名快照。实际启用能力由服务的 Agent Card 声明。 */
  public static knownMethods(): readonly string[] {
    return [...A2aProtocol.KNOWN_METHODS];
  }

  /** @param method 线上方法名。@returns 标准方法；未知或旧版方法返回 undefined。 */
  public static normalizeMethod(method: string): string | undefined {
    return A2aProtocol.KNOWN_METHODS.has(method) ? method : undefined;
  }

  /** @param header A2A-Version；缺失属于旧版请求。@returns 支持的显式版本。 */
  public static negotiateVersion(header: string | undefined): string | undefined {
    const version = header?.trim();
    return version !== undefined && A2aProtocol.SUPPORTED_VERSIONS.includes(version) ? version : undefined;
  }

  /**
   * 按 `allowedTenants` 准入请求自述的租户（未配置 `tenantTokens` 时的旧行为）。
   *
   * **仅命名空间、非鉴权隔离**（2026-12-12 CR5/p26-4）：单令牌模型下 tenant 是客户端自述值，
   * 持令牌者写另一个受准租户即可读写/取消其任务。要隔离必须配置 `A2aServerOptions.tenantTokens`
   * （此时租户由匹配的令牌推出，本方法不参与）。
   * @param tenant 请求自述租户。
   * @param allowed 宿主准入清单（缺省只放行 {@link A2aProtocol.DEFAULT_TENANT}）。
   * @returns 获准租户；不在清单内为 undefined。
   */
  public static routeTenant(tenant: string | undefined, allowed: readonly string[] | undefined): string | undefined {
    const requested = tenant === undefined || tenant.trim() === '' ? A2aProtocol.DEFAULT_TENANT : tenant.trim();
    return (allowed ?? [A2aProtocol.DEFAULT_TENANT]).includes(requested) ? requested : undefined;
  }

  /**
   * 由**令牌**推出租户（配置 `tenantTokens` 后的唯一租户来源）。
   *
   * 2026-12-12 CR5/p26-4：配置租户令牌后，租户不再是客户端自述值——令牌与会话/任务/挂起现场
   * 绑定，因此 A 的令牌推不出 b，也就读写/取消不了 b 的任务。请求里的 `tenant` 字段由调用方
   * 做一致性校验（不匹配即拒）。
   * @param token 请求携带的 Bearer 令牌（缺省 = 未提供）。
   * @param tokens 租户 → 令牌表。
   * @returns 匹配的租户；无匹配为 undefined（fail-closed）。
   */
  public static tenantOfToken(token: string | undefined, tokens: Readonly<Record<string, string>>): string | undefined {
    if (token === undefined || token === '') return undefined;
    for (const [tenant, expected] of Object.entries(tokens)) {
      if (A2aProtocol.tokenEquals(token, expected)) return tenant;
    }
    return undefined;
  }

  /**
   * 常量时间比较令牌（长度不同直接失败；避免按字符提前返回的时序侧信道）。
   * @param provided 请求携带的令牌。
   * @param expected 配置的令牌。
   * @returns 一致时为 true。
   */
  private static tokenEquals(provided: string, expected: string): boolean {
    const actual = Buffer.from(provided, 'utf8');
    const want = Buffer.from(expected, 'utf8');
    return actual.length === want.length && timingSafeEqual(actual, want);
  }
}
