/**
 * 凭据输出打码（**单一事实源**）。
 *
 * ## 为什么收进内核 util
 *
 * 同仓曾有**三处独立打码实现**（注释自证口径分裂）：
 *  1. `--dump-config` 输出打码——冒烟实测发现 `apiKey` 明文进终端/日志/截图后补的；
 *  2. 服务端配置回传（serverConfigStore / appServerState）——「UI 回传一律打码、原文不回显」；
 *  3. provider Key 展示（`maskKey`：保留前 3 后 4）。
 *
 * 同一份数据三条出口两种口径，必有一条是错的。本类把「什么算凭据、怎么遮」收成一处，
 * 调用方（CLI dump / 服务端回传 / Key 展示）一律委托本类。
 *
 * ## 打码范围（宁可多遮）
 *
 * - 任何层级上**键名**像凭据的字段（`apiKey` / `token` / `secret` / `password` /
 *   `credential` / `authorization`）⇒ 值换成 {@link SecretRedactor.MASK}；
 * - `env` / `headers`：只遮**名字**像凭据的条目（保留 `PATH` 等非敏感值，便于排障）；
 * - `auth`：整块遮掉（MCP 认证配置里字段名因厂商而异，逐字段判断不可靠）。
 *
 * 边界：这是**输出层**打码，不是加密；不做权限校验（调用方决定谁能看打码后的形态）。
 * 若未来输出里出现新的凭据容器，必须同步扩展 {@link SecretRedactor.SECRET_CONTAINERS}。
 */

/** 凭据打码器（纯静态：递归深拷贝打码 + Key 形态打码）。 */
export class SecretRedactor {
  /** 打码后的占位文本（固定字面量，便于判据断言与用户识别）。 */
  public static readonly MASK = '<redacted>';

  /** 键名像凭据的判定（大小写不敏感）。 */
  private static readonly SECRET_KEY: RegExp =
    /(?:api[-_]?key|token|secret|password|credential|authorization)/iu;

  /** 整块遮掉的容器键（其内部字段名不可靠，逐字段判断会漏）。 */
  private static readonly SECRET_CONTAINERS: ReadonlySet<string> = new Set(['auth']);

  /** 只遮「名字像凭据」的条目的容器键（值本身多为字符串）。 */
  private static readonly FILTERED_CONTAINERS: ReadonlySet<string> = new Set(['env', 'headers']);

  /**
   * 递归打码。
   * @param value 任意可 JSON 序列化的值（通常为配置对象 / CLI 参数表）。
   * @returns 打码后的深拷贝（原对象不被修改）。
   */
  public static redact(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map((entry) => SecretRedactor.redact(entry));
    }
    if (value === null || typeof value !== 'object') {
      return value;
    }
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(source)) {
      if (SecretRedactor.SECRET_CONTAINERS.has(key)) {
        out[key] = SecretRedactor.MASK;
        continue;
      }
      if (SecretRedactor.FILTERED_CONTAINERS.has(key) && SecretRedactor.isRecord(entry)) {
        out[key] = SecretRedactor.filterSecretEntries(entry);
        continue;
      }
      out[key] = SecretRedactor.SECRET_KEY.test(key)
        ? SecretRedactor.MASK
        : SecretRedactor.redact(entry);
    }
    return out;
  }

  /**
   * Key 形态打码：保留前 3 后 4，中间星号；短 Key 全打码。凭据永不回传 UI。
   * @param key 原始 Key。
   * @returns 打码后的展示形态。
   */
  public static maskKey(key: string): string {
    if (key.length <= 8) return '****';
    return `${key.slice(0, 3)}****${key.slice(-4)}`;
  }

  /**
   * 容器内逐条判断：名字像凭据的值遮掉，其余原样保留。
   * @param record `env` / `headers` 这类键值表。
   * @returns 新的键值表。
   */
  private static filterSecretEntries(record: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) {
      out[key] = SecretRedactor.SECRET_KEY.test(key)
        ? SecretRedactor.MASK
        : SecretRedactor.redact(entry);
    }
    return out;
  }

  /**
   * 判断是否为普通键值记录（数组/null 不算）。
   * @param value 待判定的值。
   * @returns 是普通对象时为 true。
   */
  private static isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }
}
