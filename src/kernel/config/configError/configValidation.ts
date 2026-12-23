import type { SkillEntry } from '../../../contracts/ports/skill/skillEntry.ts';
import { CalibratedAutonomyConfigValidator } from "../calibratedAutonomyConfigValidator.ts";
import { CapabilityConfigValidator } from "../capabilityConfigValidator.ts";
import { CapFlowConfigValidator } from "../capflowConfigValidator.ts";
import { NUMBER_FIELDS } from "../configFieldSpecs.ts";
import type { FileConfig } from '../../../contracts/ports/config/fileConfig.ts';
import { ConfigKeyAliases } from "../configKeyAliases.ts";
import { ContextPolicyConfigValidator } from "../contextPolicyConfigValidator.ts";
import { decisionEngineConfigValidator } from "../decisionEngineConfigValidator.ts";
import { interjectionConfigValidator } from "../interjectionConfigValidator.ts";
import { ModelRouterValidation } from "./modelRouterValidation.ts";
import { limitsConfigValidator } from "../limitsConfigValidator.ts";
import { McpAuthConfigValidator } from "../mcpAuthConfigValidator.ts";
import { mediaConfigValidator } from "../mediaConfigValidator.ts";
import { permissionConfigValidator } from "../permissionConfigValidator.ts";
import { pluginConfigValidator } from "../pluginConfigValidator.ts";
import { providerPresetValidator } from "../providerPresetValidator.ts";
import { RbacConfigValidator } from "../rbacConfigValidator.ts";
import { RetrievalContextConfigValidator } from "../retrievalContextConfigValidator.ts";
import { SemanticRecallConfigValidator } from "../semanticRecallConfigValidator.ts";
import { ssrfPolicyValidator } from "../ssrfPolicyValidator.ts";
import { ToolCacheConfigValidator } from "../toolCacheConfigValidator.ts";
import { ConfigError } from "../../../contracts/errors/configError.ts";
import { ENV_MAP, isPlainObject, KNOWN_KEYS, LEGAL_KEY_HINT_LIMIT, SANDBOX_STRENGTH } from "./configErrorValues.ts";
import { ConfigFieldGuard } from "./configFieldGuard.ts";
import { SkillEntryNormalizer } from "./skillEntryNormalizer.ts";
import type { SkillManifestLoad } from "./skillManifestLoad.ts";

/** 各段自行校验并返回首个问题，文件入口按原顺序统一转成 ConfigError。 */
const sectionValidators = [
  permissionConfigValidator,
  ssrfPolicyValidator,
  providerPresetValidator,
  CapabilityConfigValidator,
  RbacConfigValidator,
  decisionEngineConfigValidator,
  mediaConfigValidator,
  pluginConfigValidator,
  interjectionConfigValidator,
  CalibratedAutonomyConfigValidator,
  RetrievalContextConfigValidator,
  SemanticRecallConfigValidator,
  ContextPolicyConfigValidator,
  ToolCacheConfigValidator,
  CapFlowConfigValidator,
] as const;

export class ConfigValidation {
  private static readonly MCP_SERVER_KEYS: ReadonlySet<string> = new Set([
    'name',
    'command',
    'args',
    'env',
    'cwd',
    'url',
    'headers',
    'auth',
  ]);

  /**
   * validateMcpServers — module-level helper moved into ConfigValidation.
   * @param {FileConfig} cfg - cfg
   * @returns {void} - result
   */
  public static validateMcpServers(cfg: FileConfig): void {
    const servers = (cfg as Record<string, unknown>).mcpServers;
    if (servers === undefined) {
      return;
    }
    if (!Array.isArray(servers)) {
      throw new ConfigError(`mcpServers 应为数组`);
    }
    // 重名会让后一条静默顶替前一条：McpGateway 以 name 为连接键，后者会先 dispose 前者的
    // 连接并注销其全部工具——配置里复制粘贴一个重名条目，第一台服务器的工具面就消失了。
    const seenNames = new Map<string, number>();
    for (const [index, server] of servers.entries()) {
      if (typeof server !== 'object' || server === null) {
        throw new ConfigError(`mcpServers[${String(index)}] 需为对象`);
      }
      const record = server as Record<string, unknown>;
      if (typeof record.name !== 'string') {
        throw new ConfigError(`mcpServers[${String(index)}] 需含字符串 name`);
      }
      const previous = seenNames.get(record.name);
      if (previous !== undefined) {
        throw new ConfigError(
          `mcpServers 名称重复："${record.name}" 同时出现在下标 ${String(previous)} 与 ${String(index)}；` +
            `后一条会顶替前一条的连接与工具（fail-closed，请改成唯一名称）`,
        );
      }
      seenNames.set(record.name, index);
      // M117 文件面补全：条目内未知键 fail-closed（顶层有 KNOWN_KEYS 拦截，条目内此前没有）。
      for (const key of Object.keys(record)) {
        if (!ConfigValidation.MCP_SERVER_KEYS.has(key)) {
          throw new ConfigError(
            `mcpServers[${String(index)}] 含未知键 "${String(key)}"（允许：${[...ConfigValidation.MCP_SERVER_KEYS].join(' / ')}）——拼错的字段会被静默忽略，故 fail-closed`,
          );
        }
      }
      // M117 文件面补全：env / cwd 与运行时 McpServerConfig 同形（连接器早已消费）。
      if (
        record.env !== undefined &&
        (typeof record.env !== 'object' ||
          record.env === null ||
          Array.isArray(record.env) ||
          Object.values(record.env as Record<string, unknown>).some((value) => typeof value !== 'string'))
      ) {
        throw new ConfigError(`mcpServers[${String(index)}].env 必须是字符串键值对象`);
      }
      if (record.cwd !== undefined && (typeof record.cwd !== 'string' || record.cwd === '')) {
        throw new ConfigError(`mcpServers[${String(index)}].cwd 必须是非空字符串`);
      }
      // R4/p07-4：`args` 必须是非空元素数组——字符串会被连接器 `[...server.args]` 展开成
      // 逐字符参数（静默错参数），对象/数字则在装配期抛裸 TypeError（错误距离配置文件很远）。
      // 与本文件对 env/cwd/headers 的标准一致：写错就 fail-closed 点名。
      if (record.args !== undefined) {
        if (
          !Array.isArray(record.args) ||
          record.args.some((arg) => typeof arg !== 'string' || arg === '')
        ) {
          throw new ConfigError(
            `mcpServers[${String(index)}].args 必须是字符串数组（每项非空；对象/数字/单个字符串都会被连接器按错参数处理）`,
          );
        }
      }
      // 二形态 fail-closed：stdio 给 command，远端给 http/https url；二者恰好其一。
      // R4/p07-4：`command: ""` 不再算「有命令」——空串 spawn 只会 ENOENT。
      const hasCommand = typeof record.command === 'string' && record.command.trim() !== '';
      const hasUrl =
        typeof record.url === 'string' && /^https?:\/\//i.test(record.url) && record.url !== '';
      if (hasCommand === hasUrl) {
        throw new ConfigError(
          `mcpServers[${String(index)}]（${String(record.name)}）需二选一：本地进程给字符串 command，` +
            `或远端服务器给 http/https 的 url（不可同时给、不可都不给）`,
        );
      }
      if (hasCommand && (record.headers !== undefined || record.auth !== undefined)) {
        throw new ConfigError(
          `mcpServers[${String(index)}]（${String(record.name)}）的 headers/auth 仅适用于远端 url 形态`,
        );
      }
      // review-r20 P2-5：env/cwd/args 仅适用于 stdio command 形态——url 形态带这些键此前被
      // 静默忽略（正是 M117 自称堵掉的「声明-校验-接线」缺口在同一形态上的残留）。
      if (
        !hasCommand &&
        (record.env !== undefined || record.cwd !== undefined || record.args !== undefined)
      ) {
        throw new ConfigError(
          `mcpServers[${String(index)}]（${String(record.name)}）的 env/cwd 仅适用于本地 command 形态（args 同理）——远端 url 服务器没有子进程，写了也会被静默忽略，故 fail-closed`,
        );
      }
      if (record.headers !== undefined) {
        if (
          typeof record.headers !== 'object' ||
          record.headers === null ||
          Array.isArray(record.headers) ||
          Object.values(record.headers as Record<string, unknown>).some(
            (value) => typeof value !== 'string',
          )
        ) {
          throw new ConfigError(`mcpServers[${String(index)}].headers 必须是字符串键值对象`);
        }
      }
      if (record.auth !== undefined) {
        const message = McpAuthConfigValidator.validate(record.auth, `mcpServers[${index}].auth`);
        if (message !== undefined) {
          throw new ConfigError(message);
        }
      }
    }
  }

  /**
   * validateWorkspaces — module-level helper moved into ConfigValidation.
   * @param {FileConfig} cfg - cfg
   * @returns {void} - result
   */
  public static validateWorkspaces(cfg: FileConfig): void {
    const workspaces = (cfg as Record<string, unknown>).workspaces;
    if (workspaces === undefined) {
      return;
    }
    if (
      !Array.isArray(workspaces) ||
      workspaces.some((w) => typeof w !== 'string' || w.trim() === '')
    ) {
      throw new ConfigError(`workspaces 需为非空字符串数组`);
    }
  }

  /**
   * validateModelRouter — 委托给 `ModelRouterValidation`（2026-12-12 CR4 拆类：原类到上帝类阈值）。
   * @param cfg 配置文件视图。
   * @returns 无返回值。
   */
  public static validateModelRouter(cfg: FileConfig): void {
    ModelRouterValidation.validate(cfg);
  }

  /**
   * validateProviderKeys — module-level helper moved into ConfigValidation.
   * @param {FileConfig} cfg - cfg
   * @returns {void} - result
   */
  public static validateProviderKeys(cfg: FileConfig): void {
    for (const field of ['providerKeys', 'providerKeysDpapi'] as const) {
      const providerKeys = (cfg as Record<string, unknown>)[field];
      if (providerKeys === undefined) {
        continue;
      }
      if (
        typeof providerKeys !== 'object' ||
        providerKeys === null ||
        Array.isArray(providerKeys)
      ) {
        throw new ConfigError(`${String(field)} 应为「厂商标识 → Key」对象`);
      }
      for (const [vendor, key] of Object.entries(providerKeys)) {
        if (typeof key !== 'string' || key.length === 0) {
          throw new ConfigError(`${String(field)}["${String(vendor)}"] 应为非空字符串`);
        }
      }
    }
  }

  /**
   * 校验「提权沙箱 ≥ 基础沙箱」——提权不得比基础更宽松（fail-closed）。
   *
   * 2026-11-08 审计 P1：`sandbox: "restricted"` + `elevatedSandbox: "passthrough"` 这类配置
   * 声明上就比基础更弱；配合 `escalation: "auto"` 等于「被 restricted 拒绝的命令自动全放行」。
   * 组合根的**缺省**已改为不可提权（见 `CorePortsAssembler`），这里再在写入路径拦住
   * 「显式声明了一个更弱的提权档」——静默接受会让人以为隔离已收紧。
   *
   * 只比较两档都声明的情况：基础档未声明时其真实档位由运行时探测决定，配置层无从判断，
   * 不臆断（运行时缺省已是 fail-closed）。
   *
   * @param cfg 已归一化的配置。
   * @throws ConfigError 提权档弱于基础档
   */
  public static validateSandboxEscalation(cfg: FileConfig): void {
    const raw = cfg as Record<string, unknown>;
    const base = raw['sandbox'];
    const elevated = raw['elevatedSandbox'];
    if (typeof elevated !== 'string') {
      return;
    }
    if (typeof base !== 'string') {
      // 基础档未声明时，配置层无法判断提权档是否更宽松——单独声明提权档本身不臆断
      // （运行时缺省是 fail-closed 探测）。但 `escalation: auto` 会把「基础档拒绝」直接
      // 交给提权档复核：此时 `elevatedSandbox: passthrough` 等于把工作区隔离整层撤销。
      // 故只在「自动提权」这个组合上要求显式声明基础档。
      if (raw['escalation'] !== 'auto') {
        return;
      }
      throw new ConfigError(
        `escalation="auto" 且已声明 elevatedSandbox "${String(elevated)}"，但未声明 sandbox：` +
          `自动提权会用提权档复核基础档的拒绝，配置层无法判断两者强弱（fail-closed）。` +
          `请显式声明 sandbox，或改用 escalation=deny/ask，或删掉 elevatedSandbox`,
      );
    }
    const baseRank = SANDBOX_STRENGTH[base];
    const elevatedRank = SANDBOX_STRENGTH[elevated];
    if (baseRank === undefined || elevatedRank === undefined || elevatedRank >= baseRank) {
      return;
    }
    throw new ConfigError(
      `elevatedSandbox "${String(elevated)}" 弱于基础沙箱 "${String(base)}"：提权后反而更宽松` +
        `（fail-closed 拒绝；请把 elevatedSandbox 配成不弱于基础档，或直接删掉该键改用缺省不可提权）`,
    );
  }

  /**
   * 校验 `skills`（受种技能池）：数组，每项含非空 name/description/instructions，可选 tags。
   *
   * 规则与 `--skills <file.json>` 共用 {@link normalizeSkillEntries}——两个入口一份校验，
   * 避免「文件能写、CLI 报错」这类因入口不同而分叉的判定。
   *
   * @param {FileConfig} cfg - cfg
   * @returns {void} - result
   */
  public static validateSkills(cfg: FileConfig): void {
    const skills = (cfg as Record<string, unknown>).skills;
    if (skills === undefined) {
      return;
    }
    // 校验与**归一化**一并落地（写回 cfg），而不是只校验不落地：
    // 配置里写 `name: " a "` 若只校验不裁剪，会通过校验却在 `SkillRegistry.match()` 里永远命中不了
    // ——技能名对不上文本，症状是「配了但从不生效」，属最难查的静默失效。
    // 归一化同时丢弃莫尔/固化等运行时字段（见 `SkillEntry`），避免配置伪造涌现/固化来源。
    (cfg as Record<string, unknown>).skills = ConfigValidation.normalizeSkillEntries(
      skills,
      'attestkern.json',
    );
  }

  /**
   * 合法配置键的**唯一出口**（F9，2026-10-11）。
   *
   * 为什么需要它：此前"配置里某个键不被支持"的报错只有一句
   * `未知配置项 "x"（标准名 "x" 不被支持）` —— 用户拿不到**任何**可行动的出口，
   * 只能去翻源码；而 bundle 补丁层的告警更糟：`catch {}` 把原因整个吞掉，只剩
   * "忽略非法配置项: x"。本方法把 `KNOWN_KEYS` 暴露为公开面，供报错文案、诊断与判据共用
   * （**单一来源**：清单仍只在本文件的 `KNOWN_KEYS` 里维护一处）。
   * @returns 升序的合法键数组（拷贝，调用方改不动清单）。
   */
  public static knownConfigKeys(): readonly string[] {
    return [...KNOWN_KEYS].sort();
  }

  /**
   * 合法键的**有界**提示文案（供报错与告警复用）。
   *
   * 有界的原因：键表有数十项，塞进一行启动告警会淹掉真正有用的那句。故只列前
   * {@link LEGAL_KEY_HINT_LIMIT} 项 + 总数 + 一个**真能跑**的出口（M118：机读清单
   * `ConfigValidation.knownConfigKeys()`——内核仓并无 attestkern.json.example，旧文案指鹿为马）。
   * @returns 单行提示（形如 `可用：a / b / …（共 N 项，机读完整清单：ConfigValidation.knownConfigKeys()）`）。
   */
  private static legalKeysHint(): string {
    const keys = ConfigValidation.knownConfigKeys();
    const head = keys.slice(0, LEGAL_KEY_HINT_LIMIT).join(' / ');
    // 键表恒大于展示上限（数十项），总数与机读清单在文案里点明——不再保留「是否截断」的数据驱动分支。
    return `可用：${String(head)}（共 ${String(keys.length)} 项，机读完整清单：ConfigValidation.knownConfigKeys()）`;
  }

  /** did-you-mean 的编辑距离上界（≤2 覆盖单字符增删改 + 相邻换位；再远就是另一个词了）。 */
  private static readonly DID_YOU_MEAN_MAX_DISTANCE = 2;

  /**
   * 在合法键里找与拼错键最接近的一个（M118 配置错误自愈；建议文案键 `configError.didYouMean.result.1`）。
   * @param candidate 拼错的键（别名映射后仍不认识的）。
   * @returns 编辑距离 ≤ {@link DID_YOU_MEAN_MAX_DISTANCE} 的最接近合法键（并列取字典序首个）；无近似时 undefined。
   */
  private static closestKnownKey(candidate: string): string | undefined {
    let best: string | undefined = undefined;
    let bestDistance = ConfigValidation.DID_YOU_MEAN_MAX_DISTANCE + 1;
    for (const known of ConfigValidation.knownConfigKeys()) {
      const distance = ConfigValidation.editDistanceOf(candidate, known);
      if (distance <= ConfigValidation.DID_YOU_MEAN_MAX_DISTANCE && distance < bestDistance) {
        bestDistance = distance;
        best = known;
      }
    }
    return best;
  }

  /**
   * 两个小写键的 Levenshtein 编辑距离（滚动数组 DP；键表 ≤60 项，成本可忽略）。
   * @param left 左词。
   * @param right 右词。
   * @returns 最小编辑距离。
   */
  private static editDistanceOf(left: string, right: string): number {
    let previous: number[] = [];
    for (let j = 0; j <= right.length; j += 1) previous.push(j);
    for (let i = 1; i <= left.length; i += 1) {
      const current = [i];
      for (let j = 1; j <= right.length; j += 1) {
        // noUncheckedIndexedAccess：DP 行内取值显式兜底（越界只在键长为 0 的退化态出现，恒 INFINITY 不参与最小化）。
        // 三分支 = 删除（上一行同列 +1）/ 插入（本行左邻 +1）/ 替换（对角 + 代价）——**两个 +1 都不可省**：
        // review-r20 P0-1 实测「删 +1 ⇒ editDistanceOf('ab','a')=0、超距键照样建议」——TS strictness
        // 改写时 `a + 1` 变 `a ?? INF` 极易丢运算符，这里逐字钉死。
        // 三个下标都落在本行/上一行区间内（DP 数组长度 = right.length + 1）——断言只为去掉不可达兜底。
        const substitute = (previous[j - 1] as number) + (left[i - 1] === right[j - 1] ? 0 : 1);
        current.push(Math.min((previous[j] as number) + 1, (current[j - 1] as number) + 1, substitute));
      }
      previous = current;
    }
    return previous[right.length] as number;
  }

  /** 把任意层原始对象归一化为标准 FileConfig（别名映射 + 类型/枚举校验 + 未知 key 拦截）。 */
  public static normalizeConfig(raw: Record<string, unknown>): FileConfig {
    const out: Record<string, unknown> = {};
    for (const [rawKey, value] of Object.entries(raw)) {
      if (value === undefined) {
        continue;
      }
      const key = ConfigKeyAliases.canonical(rawKey);
      if (!KNOWN_KEYS.has(key)) {
        // 报错必须**可行动**：点名非法键 + 给出合法键出口（此前只有前半句，用户无处可查）；
        // M118 起再附 did-you-mean（编辑距离 ≤2 的最接近合法键——typo 一眼可修）。
        const suggestion = ConfigValidation.closestKnownKey(key);
        throw new ConfigError(
          `未知配置项 "${String(rawKey)}"（标准名 "${String(key)}" 不被支持）；${String(ConfigValidation.legalKeysHint())}` +
            (suggestion === undefined ? '' : `（想写的是「${suggestion}」吗？）`),
        );
      }
      if (Object.hasOwn(out, key)) throw new ConfigError(`重复配置项 "${key}"，请只保留一个规范键`);
      out[key] = value;
    }
    ConfigValidation.validateConfig(out as FileConfig);
    return out as FileConfig;
  }

  /**
   * 校验并归一化「声明式技能子集」（配置文件 `skills` 与 CLI `--skills <file.json>` 共用同一份规则）。
   *
   * 实现已拆到 `SkillEntryNormalizer`（原类到上帝类阈值）；本方法只保留对外入口。
   * 签名包在归一化**之前**强制验签（缺可信公钥即拒绝，见 `SkillManifestGuard`）。
   * @param raw 原始值（来自 JSON：数组或 `{ skills: [...] }`）。
   * @param source 诊断用的来源标识（如 `attestkern.json` 或 `--skills <path>`）。
   * @returns 规范化后的技能子集（`tags` 缺省不写入；未声明的运行时字段一律丢弃）。
   * @throws ConfigError 结构/字段/重名/验签任一不合法（fail-closed）。
   */
  public static normalizeSkillEntries(raw: unknown, source: string): readonly SkillEntry[] {
    return SkillEntryNormalizer.normalizeEntries(raw, source);
  }

  /**
   * 校验并归一化技能包，同时**如实**给出验签状态（R4/p09-5）。
   *
   * 与 {@link normalizeSkillEntries} 的区别：本方法把 `verified`/`unverified` 显式交给
   * 调用方（`--skills` 加载点据此记录/呈现），未签名时留一条可观测告警——「加载成功」
   * 不得被默认读成「已验签」。
   * @param raw 原始值（数组 / `{skills:[...]}` / 签名包）。
   * @param source 诊断用的来源标识。
   * @returns 规范化技能清单 + 验签状态。
   * @throws ConfigError 结构/字段/重名/验签任一不合法。
   */
  public static normalizeSkillPackage(raw: unknown, source: string): SkillManifestLoad {
    return SkillEntryNormalizer.normalizePackage(raw, source);
  }

  /**
   * 严格校验已归一化配置的类型与枚举（未知 key 已在 normalize 阶段拦截）。
   *
   * @param cfg 已归一化的配置
   * @throws ConfigError 任一字段族校验失败（fail-closed）
   */
  public static validateConfig(cfg: FileConfig): void {
    ConfigFieldGuard.validateFields(cfg);
    ConfigValidation.validateWorkspaces(cfg);
    ConfigValidation.validateProviderKeys(cfg);
    ConfigValidation.validateSkills(cfg);
    ConfigValidation.validateSandboxEscalation(cfg);
    const issue = limitsConfigValidator.validate(cfg);
    if (issue !== undefined) throw new ConfigError(issue);
    ConfigValidation.validateSections(cfg);
  }

  /** 仅处理文件和 SDK 同形的声明段，限额由各自的切片入口校验。 */
  public static validateSections(cfg: FileConfig): void {
    ConfigValidation.validateMcpServers(cfg);
    ConfigValidation.validateModelRouter(cfg);
    ConfigFieldGuard.validateEvolutionRlvr(cfg);
    for (const validator of sectionValidators) {
      const message = validator.validate(cfg);
      if (message !== undefined) throw new ConfigError(message);
    }
  }

  /**
   * 已知标准配置键全集（只读、排序）。
   *
   * 存在理由：工作区信任闸需要「新增配置键必须分类为安全/权威」的全覆盖判据；
   * 没有公开出口时判据只能抄一份键表，抄的时候就会漂。
   * @returns 排序后的键名数组。
   */
  public static knownKeys(): readonly string[] {
    return [...KNOWN_KEYS].sort();
  }

  /** 从环境变量读取配置层（ATTESTKERN_* 映射为标准 key，数字字段做 coerce）。 */
  public static readEnvConfig(environment: Readonly<NodeJS.ProcessEnv>): Partial<FileConfig> {
    const coerced: Record<string, unknown> = {};
    for (const [envKey, stdKey] of Object.entries(ENV_MAP)) {
      const rawValue = environment[envKey];
      if (rawValue === undefined) continue;
      // 2026-11-11 审计 P2：空白值必须按「未设置」处理。旧实现只判 `!== ''`，
      // `ATTESTKERN_MAX_STEPS=" "` 会走 `Number(' ') === 0`，而 `maxSteps=0` 的语义是
      // 「不限步数」——一个引号写歪的变量就把步数上限静默关掉了（env 还是最高层）。
      const value = rawValue.trim();
      if (value === '') continue;
      coerced[stdKey] = NUMBER_FIELDS.has(stdKey)
        ? ConfigValidation.parseEnvNumber(envKey, value)
        : value;
    }
    if (Object.keys(coerced).length === 0) {
      return {};
    }
    return ConfigValidation.normalizeConfig(coerced);
  }

  /**
   * 解析数值型环境变量（**拒绝非十进制字面量**）。
   *
   * `Number('0x20')` / `Number('Infinity')` 都会给出「看似合法」的值：前者静默改语义
   * （十六进制），后者能穿过部分范围校验。数值 env 只接受十进制字面量（可带小数/指数），
   * 其余一律 fail-closed 抛配置错误——配置错误必须在启动时可见，而不是变成运行期怪行为。
   * @param envKey 环境变量名（报错点名）。
   * @param value 已 trim 的原始值。
   * @returns 解析后的有限数值。
   * @throws ConfigError 不是十进制字面量或不是有限数时。
   */
  private static parseEnvNumber(envKey: string, value: string): number {
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u.test(value)) {
      throw new ConfigError(
        `环境变量 ${envKey} 的值 "${value}" 不是合法的十进制数字（数值项只接受十进制字面量）`,
      );
    }
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) {
      throw new ConfigError(
        `环境变量 ${envKey} 的值 "${value}" 不是合法的十进制数字（数值项只接受十进制字面量）`,
      );
    }
    return parsed;
  }

  /**
   * 多层合并：靠后层非零值覆盖靠前层。
   *
   * 2026-10-21 修：此前只按顶层 key 赋值，`permission` / `a2a` / `evolutionRlvr` 这类
   * **嵌套段**会被上层「只改一个子键」整段吞掉（实测 `{permission:{rules}}` +
   * `{permission:{defaultDecision}}` ⇒ 只剩 defaultDecision，规则静默消失）。
   * 现在对普通对象**逐子键递归合并**；数组与标量仍整体替换（`mcpServers` / `skills`
   * 等列表的语义是「这一层给出一份完整清单」，拼接会产生无法删除的幽灵项）。
   * @param layers 从低到高的配置层（undefined 跳过）。
   * @returns 合并后的配置。
   */
  public static mergeConfigs(...layers: readonly Partial<FileConfig>[]): FileConfig {
    let result: Record<string, unknown> = {};
    for (const layer of layers) {
      if (layer === undefined) {
        continue;
      }
      result = ConfigValidation.mergeLayer(result, layer as Record<string, unknown>);
    }
    // 2026-11-12 审计 P1（M53）：跨字段守卫必须在**合并产物**上复验——各层逐个通过
    // 验证不代表组合合法（user 层 sandbox=restricted + env 层 elevated=passthrough
    // 正是 2026-11-08 P1 守卫要拒的组合，逐层验证挡不住）。合并后校验失败即抛。
    const merged = result as FileConfig;
    ConfigValidation.validateConfig(merged);
    return merged;
  }

  /**
   * 递归合并一层普通对象（数组/标量替换）。
   * @param base 已合并的基底。
   * @param patch 本层覆盖值。
   * @returns 新对象（不修改入参）。
   */
  private static mergeLayer(
    base: Record<string, unknown>,
    patch: Record<string, unknown>,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) {
        continue;
      }
      const current = out[key];
      out[key] =
        isPlainObject(current) && isPlainObject(value)
          ? ConfigValidation.mergeLayer(current, value)
          : value;
    }
    return out;
  }
}
