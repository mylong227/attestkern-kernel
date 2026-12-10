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

  /** @param method 线上方法名。@returns 标准方法；未知或旧版方法返回 undefined。 */
  public static normalizeMethod(method: string): string | undefined {
    return A2aProtocol.KNOWN_METHODS.has(method) ? method : undefined;
  }

  /** @param header A2A-Version；缺失属于旧版请求。@returns 支持的显式版本。 */
  public static negotiateVersion(header: string | undefined): string | undefined {
    const version = header?.trim();
    return version !== undefined && A2aProtocol.SUPPORTED_VERSIONS.includes(version) ? version : undefined;
  }

  /** @param tenant 请求租户。@param allowed 宿主准入清单。@returns 获准租户。 */
  public static routeTenant(tenant: string | undefined, allowed: readonly string[] | undefined): string | undefined {
    const requested = tenant === undefined || tenant.trim() === '' ? A2aProtocol.DEFAULT_TENANT : tenant.trim();
    return (allowed ?? [A2aProtocol.DEFAULT_TENANT]).includes(requested) ? requested : undefined;
  }
}
