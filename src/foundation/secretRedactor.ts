/** foundation 归属（阶段3步骤3.4-a）：文本脱敏（SecretRedactor），零依赖纯算法叶子，不碰 I/O/env/时钟/业务实现。 */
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
 *   `credential` / `authorization` / `*Key` 后缀：`signingKey` / `hmacKey` / `privateKey` …）
 *   ⇒ 值换成 {@link SecretRedactor.MASK}；
 * - `providerKeys` / `providerKeysDpapi`：整表每个值都遮（保留厂商标识，便于排障）；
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

  /**
   * 键名中「像凭据」的词素（大小写/分隔符无关，按 camelCase 与 `-`/`_` 切词后判定）。
   *
   * 2026-11-08 审计 P2：旧正则只有 `apiKey|token|secret|password|credential|authorization`，
   * 于是 `providerKeys`（FileConfig 的厂商 Key 表）、`signingKey`、`hmacKey`、`privateKey`
   * 全部明文外泄。现在覆盖 api/access/secret/private/signing/hmac/encryption/vault + 任意
   * `*Key` 后缀；切词判定保证 `monkey` / `keyboard` 这类普通单词不被误伤（它们不是独立词 `key`）。
   */
  private static readonly SECRET_WORDS: ReadonlySet<string> = new Set([
    'key',
    'keys',
    'token',
    'tokens',
    'secret',
    'secrets',
    'password',
    'passwd',
    'credential',
    'credentials',
    'authorization',
    'apikey',
    'accesskey',
    'secretkey',
    'privatekey',
    'signingkey',
    'hmackey',
    'encryptionkey',
    'vaultkey',
  ]);

  /** 整块遮掉的容器键（其内部字段名不可靠，逐字段判断会漏）。 */
  private static readonly SECRET_CONTAINERS: ReadonlySet<string> = new Set(['auth']);

  /**
   * 「值全是凭据」的容器键：保留厂商/条目名，遮掉每个值。
   *
   * 2026-11-08 审计 P2：`providerKeys` / `providerKeysDpapi` 是「厂商标识 → Key」表，
   * 条目名（openai/…）不是凭据，但每个值都是——按条目名判定会整表漏光。
   */
  private static readonly SECRET_VALUE_MAPS: ReadonlySet<string> = new Set([
    'providerKeys',
    'providerKeysDpapi',
  ]);

  /** 只遮「名字像凭据」的条目的容器键（值本身多为字符串）。 */
  private static readonly FILTERED_CONTAINERS: ReadonlySet<string> = new Set(['env', 'headers']);

  /**
   * 自由文本里的**已知凭据形态**（宁可多遮：命中即整段替换）。
   *
   * 2026-11-07 审计 P1：工具输出会整段落盘/进 SSE/进审计包，而 `redact()` 只处理
   * 结构化配置对象，对自由文本零覆盖 ⇒ 模型 `cat .env` 一下就把密钥写进了所有出口。
   * 本表只收**高置信度**形态（带厂商前缀或 PEM 头），避免把普通单词误伤成占位符。
   */
  private static readonly TEXT_PATTERNS: readonly RegExp[] = [
    // PEM 私钥块（RSA/EC/OPENSSH/PGP…）。
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gu,
    // OpenAI / Anthropic / DeepSeek 风格。
    /\bsk-[A-Za-z0-9_-]{16,}/gu,
    // AWS Access Key ID。
    /\bAKIA[0-9A-Z]{16}\b/gu,
    // GitHub token。
    /\bgh[pousr]_[A-Za-z0-9]{20,}\b/gu,
    // Slack token。
    /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/gu,
    // Google API key。
    /\bAIza[0-9A-Za-z_-]{35}\b/gu,
    // JWT（三段 base64url）。
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/gu,
  ];

  /**
   * 自由文本里的**键值赋值**形态（保留键名，只遮值）。
   *
   * 覆盖 `API_KEY=...` / `"token": "..."` / `password: ...` 三种常见写法；
   * 值至少 8 个字符，避免把 `token: none` 这类说明误遮。
   *
   * 2026-12-12 CR4：补上 `*_URL` / `connection[_-]string` 这类**连接串容器**——它们的值
   * 常内嵌口令（`DATABASE_URL=postgres://u:p@h/db`、`REDIS_URL=redis://:pw@h`），旧词表
   * 一个都不认，于是整条连接串原样外泄。
   */
  private static readonly ASSIGNMENT_PATTERN: RegExp =
    /\b(api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key|signing[_-]?key|hmac[_-]?key|encryption[_-]?key|vault[_-]?key|access[_-]?token|auth[_-]?token|secret|password|passwd|credential|authorization|connection[_-]?string|(?:[a-z0-9]+[_-])+url|url)\b(["']?)(\s*[:=]\s*)(["']?)([^\s'"]{8,})\4/giu;

  /** `Authorization: Bearer <token>` 的令牌段。 */
  private static readonly BEARER_PATTERN: RegExp = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gu;

  /**
   * 其他认证方案的令牌段（`Basic` / `Token` / `Negotiate` / `Digest`）。
   *
   * 2026-12-12 CR4：类注释把 `authorization` 列在覆盖词表里，但值段只允许 `Bearer`，
   * 于是 `Authorization: Basic dXNlcjpwYXNz` 里的口令原样外泄。Basic/Token 与 Bearer
   * 是同一置信度等级（都自带方案前缀），一并打码。
   */
  private static readonly AUTH_SCHEME_PATTERN: RegExp =
    /\b(Basic|Token|Negotiate|Digest)(\s+)[A-Za-z0-9._~+/=-]{8,}/gu;

  /**
   * 自由文本里的 **URL 内嵌凭据**（`scheme://user:password@host`）。
   *
   * 这类形态既可能出现在 `*_URL` 赋值里，也可能出现在日志/堆栈/连接错误文案里——
   * 只按赋值键名遮会漏掉后者。保留 scheme（排障要看协议），用户信息整段替换。
   */
  private static readonly URL_CREDENTIAL_PATTERN: RegExp =
    /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/giu;

  /**
   * 自由文本打码：已知凭据形态 + URL 内嵌凭据 + 键值赋值 + 各认证方案令牌。
   *
   * 用于工具输出这类**不可信自由文本**在下盘/进 SSE/进审计包之前的最后一道关口。
   * 不是完整性保障（无法识别任意熵的随机串），而是把最常见的高危形态清掉。
   *
   * @param text 原始文本。
   * @returns 打码后的文本；无命中时原样返回（零拷贝语义：内容相等）。
   */
  public static redactText(text: string): string {
    if (text === '') {
      return text;
    }
    let out = text;
    for (const pattern of SecretRedactor.TEXT_PATTERNS) {
      out = out.replace(pattern, SecretRedactor.MASK);
    }
    // URL 内嵌凭据先于赋值处理：`*_URL=postgres://u:p@h` 会同时命中两条规则，
    // 先遮用户信息再遮整值，结果一致且单条日志里的裸 URL 也被覆盖。
    out = out.replace(
      SecretRedactor.URL_CREDENTIAL_PATTERN,
      (_match, scheme: string) => `${scheme}${SecretRedactor.MASK}@`,
    );
    out = out.replace(
      SecretRedactor.ASSIGNMENT_PATTERN,
      (_match, key: string, keyQuote: string, separator: string, valueQuote: string) =>
        `${key}${keyQuote}${separator}${valueQuote}${SecretRedactor.MASK}${valueQuote}`,
    );
    out = out.replace(
      SecretRedactor.AUTH_SCHEME_PATTERN,
      (_match, scheme: string, spaces: string) => `${scheme}${spaces}${SecretRedactor.MASK}`,
    );
    return out.replace(
      SecretRedactor.BEARER_PATTERN,
      (_match, prefix: string) => `${prefix}${SecretRedactor.MASK}`,
    );
  }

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
      if (SecretRedactor.SECRET_VALUE_MAPS.has(key) && SecretRedactor.isRecord(entry)) {
        out[key] = SecretRedactor.maskAllValues(entry);
        continue;
      }
      if (SecretRedactor.FILTERED_CONTAINERS.has(key) && SecretRedactor.isRecord(entry)) {
        out[key] = SecretRedactor.filterSecretEntries(entry);
        continue;
      }
      out[key] = SecretRedactor.isSecretKey(key)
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
    // 2026-11-12 审计 P2（M52）：≤11 字符的键保留前后共 7 字符几乎不遮（2-4 字符被星号），
    // 低熵短凭据一律全遮；≥12 才保留前 3 后 4 的可辨识形态。
    if (key.length < 12) return '****';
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
      out[key] = SecretRedactor.isSecretKey(key)
        ? SecretRedactor.MASK
        : SecretRedactor.redact(entry);
    }
    return out;
  }

  /**
   * 「值全是凭据」的容器：保留条目名，遮掉每个值（2026-11-08 审计 P2）。
   * @param record `providerKeys` 这类「名称 → 凭据」表。
   * @returns 新的键值表（每个值都是打码占位符）。
   */
  private static maskAllValues(record: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record)) {
      out[key] = SecretRedactor.MASK;
    }
    return out;
  }

  /**
   * 键名是否像凭据（切词后判定，大小写与 `-`/`_` 无关）。
   *
   * 切词规则：camelCase 边界与任意非字母数字分隔符都算词边界；因此
   * `providerKeys` → ["provider","keys"]（命中）、`signingKey` → ["signing","key"]（命中），
   * 而 `monkey` / `keyboard` 各自是单词，**不会**被误伤。
   *
   * @param key 对象键名（或 env/header 条目名）。
   * @returns 像凭据时为 true。
   */
  /**
   * 不是凭据的「token 计数器」键（归一化后比较）。
   *
   * `totalTokens` / `promptTokens` 这类用量计数命中 `tokens` 词素会被误遮成 `<redacted>`，
   * 把可观测性读数毁掉；它们是计量而非凭据。
   */
  private static readonly NON_SECRET_KEYS: ReadonlySet<string> = new Set([
    'totaltokens',
    'prompttokens',
    'completiontokens',
    'cachedprompttokens',
    'cachewriteprompttokens',
    'cachecreationprompttokens',
    'maxtokens',
    'maxoutputtokens',
    'turntokenbudget',
    'softtokenbudget',
    'tokenestimate',
    'tokenestimator',
  ]);

  private static isSecretKey(key: string): boolean {
    const normalized = key.replace(/[^A-Za-z0-9]/gu, '').toLowerCase();
    if (SecretRedactor.NON_SECRET_KEYS.has(normalized)) return false;
    return SecretRedactor.wordsOf(key).some((word) => SecretRedactor.SECRET_WORDS.has(word));
  }

  /**
   * 把键名切成小写词素（camelCase / 分隔符都算边界）。
   * @param key 原始键名。
   * @returns 小写词素数组（空词被丢弃）。
   */
  private static wordsOf(key: string): string[] {
    return key
      .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/gu, '$1 $2')
      .split(/[^A-Za-z0-9]+/u)
      .filter((word) => word !== '')
      .map((word) => word.toLowerCase());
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
