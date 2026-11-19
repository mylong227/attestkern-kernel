/**
 * 配置分层归一化与严格校验（#G6，分层合并 / profile 覆盖 / 严格校验）。
 *
 * 无第三方依赖、纯数据层：操作的是 `FileConfig`（纯可序列化配置），不触及任何端口对象。
 * 分层合并发生在文件配置层，端口对象的装配仍在 ConfigFactory 内进行。
 */

import { ErrorMessage } from '../util/errorMessage.ts';
import type { FileConfig } from './configFile.ts';
import type { SkillEntry } from '../skill/skill.ts';
import {
  BOOLEAN_FIELDS,
  ENUM_VALUES,
  NUMBER_FIELDS,
  STRING_FIELDS,
  ZERO_ALLOWED_FIELDS,
} from './configFieldSpecs.ts';
import { OmniError, ErrorCode } from '../../contracts/errors/omniError.ts';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { permissionConfigValidator } from './permissionConfigValidator.ts';
import { ssrfPolicyValidator } from './ssrfPolicyValidator.ts';
import { providerPresetValidator } from './providerPresetValidator.ts';
import { limitsConfigValidator } from './limitsConfigValidator.ts';
import { CapabilityConfigValidator } from './capabilityConfigValidator.ts';
import { RbacConfigValidator } from './rbacConfigValidator.ts';
import { decisionEngineConfigValidator } from './decisionEngineConfigValidator.ts';
import { mediaConfigValidator } from './mediaConfigValidator.ts';
import { pluginConfigValidator } from './pluginConfigValidator.ts';
import { interjectionConfigValidator } from './interjectionConfigValidator.ts';
import { CalibratedAutonomyConfigValidator } from './calibratedAutonomyConfigValidator.ts';
import { RetrievalContextConfigValidator } from './retrievalContextConfigValidator.ts';
import { SemanticRecallConfigValidator } from './semanticRecallConfigValidator.ts';
import { ContextPolicyConfigValidator } from './contextPolicyConfigValidator.ts';
import { ToolCacheConfigValidator } from './toolCacheConfigValidator.ts';
import { CapFlowConfigValidator } from './capflowConfigValidator.ts';
import { ConfigKeyAliases } from './configKeyAliases.ts';
import { McpAuthConfigValidator } from './mcpAuthConfigValidator.ts';
import { TextBom } from '../util/textBom.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 普通对象判定（配置合并用）。 */
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** 配置严格校验错误（fail-closed：任何未知 key / 类型 / 枚举越界都抛此错误，拒绝含糊吞掉）。 */
export class ConfigError extends OmniError {
  /** mcpServers 条目允许的键全集（M117：条目内未知键 fail-closed——typo 被静默忽略最危险）。 */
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

  public constructor(message: string) {
    super(ErrorCode.CONFIG_ERROR, KernelTexts.get('configError.constructor.text.1', { arg0: String(message) }));
  }

  /**
   * validateMcpServers — module-level helper moved into ConfigError.
   * @param {FileConfig} cfg - cfg
   * @returns {void} - result
   */
  public static validateMcpServers(cfg: FileConfig): void {
    const servers = (cfg as Record<string, unknown>).mcpServers;
    if (servers === undefined) {
      return;
    }
    if (!Array.isArray(servers)) {
      throw new ConfigError(KernelTexts.get('configError.validateMcpServers.error.1'));
    }
    for (const [index, server] of servers.entries()) {
      if (typeof server !== 'object' || server === null) {
        throw new ConfigError(KernelTexts.get('configError.validateMcpServers.error.2', { arg0: String(index) }));
      }
      const record = server as Record<string, unknown>;
      if (typeof record.name !== 'string') {
        throw new ConfigError(KernelTexts.get('configError.validateMcpServers.error.3', { arg0: String(index) }));
      }
      // M117 文件面补全：条目内未知键 fail-closed（顶层有 KNOWN_KEYS 拦截，条目内此前没有）。
      for (const key of Object.keys(record)) {
        if (!ConfigError.MCP_SERVER_KEYS.has(key)) {
          throw new ConfigError(
            KernelTexts.get('configError.validateMcpServers.error.8', {
              arg0: String(index),
              arg1: String(key),
              arg2: [...ConfigError.MCP_SERVER_KEYS].join(' / '),
            }),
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
        throw new ConfigError(KernelTexts.get('configError.validateMcpServers.error.9', { arg0: String(index) }));
      }
      if (record.cwd !== undefined && (typeof record.cwd !== 'string' || record.cwd === '')) {
        throw new ConfigError(KernelTexts.get('configError.validateMcpServers.error.10', { arg0: String(index) }));
      }
      // 二形态 fail-closed：stdio 给 command，远端给 http/https url；二者恰好其一。
      const hasCommand = typeof record.command === 'string';
      const hasUrl =
        typeof record.url === 'string' && /^https?:\/\//i.test(record.url) && record.url !== '';
      if (hasCommand === hasUrl) {
        throw new ConfigError(
          KernelTexts.get('configError.validateMcpServers.error.4', { arg0: String(index), arg1: String(record.name) }) +
            KernelTexts.get('configError.validateMcpServers.error.5'),
        );
      }
      if (hasCommand && (record.headers !== undefined || record.auth !== undefined)) {
        throw new ConfigError(
          KernelTexts.get('configError.validateMcpServers.error.6', { arg0: String(index), arg1: String(record.name) }),
        );
      }
      // review-r20 P2-5：env/cwd 仅适用于 stdio command 形态——url 形态带这两键此前被
      // 静默忽略（正是 M117 自称堵掉的「声明-校验-接线」缺口在同一形态上的残留）。
      if (!hasCommand && (record.env !== undefined || record.cwd !== undefined)) {
        throw new ConfigError(
          KernelTexts.get('configError.validateMcpServers.error.11', { arg0: String(index), arg1: String(record.name) }),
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
          throw new ConfigError(KernelTexts.get('configError.validateMcpServers.error.7', { arg0: String(index) }));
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
   * validateWorkspaces — module-level helper moved into ConfigError.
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
      throw new ConfigError(KernelTexts.get('configError.validateWorkspaces.error.1'));
    }
  }

  /**
   * validateModelRouter — module-level helper moved into ConfigError.
   * @param {FileConfig} cfg - cfg
   * @returns {void} - result
   */
  public static validateModelRouter(cfg: FileConfig): void {
    const router = (cfg as Record<string, unknown>).modelRouter;
    if (router === undefined) {
      return;
    }
    if (
      typeof router !== 'object' ||
      router === null ||
      typeof (router as Record<string, unknown>).strategy !== 'string' ||
      !Array.isArray((router as Record<string, unknown>).entries)
    ) {
      throw new ConfigError(KernelTexts.get('configError.validateModelRouter.error.1'));
    }
    const roles = (router as Record<string, unknown>).roles;
    if (roles !== undefined) {
      if (typeof roles !== 'object' || roles === null || Array.isArray(roles)) {
        throw new ConfigError(KernelTexts.get('configError.validateModelRouter.error.2'));
      }
      for (const [role, model] of Object.entries(roles)) {
        if (typeof model !== 'string' || model === '') {
          throw new ConfigError(KernelTexts.get('configError.validateModelRouter.error.3', { arg0: String(role) }));
        }
      }
    }
  }

  /**
   * validateProviderKeys — module-level helper moved into ConfigError.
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
        throw new ConfigError(KernelTexts.get('configError.validateProviderKeys.error.1', { arg0: String(field) }));
      }
      for (const [vendor, key] of Object.entries(providerKeys)) {
        if (typeof key !== 'string' || key.length === 0) {
          throw new ConfigError(KernelTexts.get('configError.validateProviderKeys.error.2', { arg0: String(field), arg1: String(vendor) }));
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
    if (typeof base !== 'string' || typeof elevated !== 'string') {
      return;
    }
    const baseRank = SANDBOX_STRENGTH[base];
    const elevatedRank = SANDBOX_STRENGTH[elevated];
    if (baseRank === undefined || elevatedRank === undefined || elevatedRank >= baseRank) {
      return;
    }
    throw new ConfigError(
      KernelTexts.get('configError.validateSandboxEscalation.error.1', { arg0: String(elevated), arg1: String(base) }) +
        KernelTexts.get('configError.validateSandboxEscalation.error.2'),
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
    (cfg as Record<string, unknown>).skills = ConfigError.normalizeSkillEntries(
      skills,
      'omniharness.json',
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
   * `ConfigError.knownConfigKeys()`——内核仓并无 omniharness.json.example，旧文案指鹿为马）。
   * @returns 单行提示（形如 `可用：a / b / …（共 N 项，机读完整清单：ConfigError.knownConfigKeys()）`）。
   */
  private static legalKeysHint(): string {
    const keys = ConfigError.knownConfigKeys();
    const head = keys.slice(0, LEGAL_KEY_HINT_LIMIT).join(' / ');
    const more = keys.length > LEGAL_KEY_HINT_LIMIT ? ' / …' : '';
    return KernelTexts.get('configError.legalKeysHint.result.1', { arg0: String(head), arg1: String(more), arg2: String(keys.length) });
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
    let bestDistance = ConfigError.DID_YOU_MEAN_MAX_DISTANCE + 1;
    for (const known of ConfigError.knownConfigKeys()) {
      const distance = ConfigError.editDistanceOf(candidate, known);
      if (distance <= ConfigError.DID_YOU_MEAN_MAX_DISTANCE && distance < bestDistance) {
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
        const substitute = (previous[j - 1] ?? Number.POSITIVE_INFINITY) + (left[i - 1] === right[j - 1] ? 0 : 1);
        current.push(Math.min((previous[j] ?? Number.POSITIVE_INFINITY) + 1, (current[j - 1] ?? Number.POSITIVE_INFINITY) + 1, substitute));
      }
      previous = current;
    }
    return previous[right.length] ?? Number.POSITIVE_INFINITY;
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
        const suggestion = ConfigError.closestKnownKey(key);
        throw new ConfigError(
          KernelTexts.get('configError.normalizeConfig.error.1', { arg0: String(rawKey), arg1: String(key), arg2: String(ConfigError.legalKeysHint()) }) +
            (suggestion === undefined ? '' : KernelTexts.get('configError.didYouMean.result.1', { arg0: suggestion })),
        );
      }
      out[key] = value;
    }
    ConfigError.validateConfig(out as FileConfig);
    return out as FileConfig;
  }

  /**
   * 校验并归一化「声明式技能子集」（配置文件 `skills` 与 CLI `--skills <file.json>` 共用同一份规则）。
   *
   * 为什么必须共用：技能会**注入系统提示**（影响模型行为），所以每条技能都要求
   * `name` / `description` / `instructions` 三件齐全且非空；只写 name 的「空技能」会静默命中
   * 却不注入任何内容，属最难查的配置错误。同一来源内重名直接拒绝——`SkillRegistry.register`
   * 遇重名会抛「技能重复注册」，那是**装配期**的错，报错点离配置文件很远。
   *
   * @param raw 原始值（来自 JSON：数组或 `{ skills: [...] }`）。
   * @param source 诊断用的来源标识（如 `omniharness.json` 或 `--skills <path>`）。
   * @returns 规范化后的技能子集（`tags` 缺省不写入；未声明的运行时字段一律丢弃）。
   * @throws ConfigError 结构/字段/重名任一不合法（fail-closed，绝不半途放行）
   */
  public static normalizeSkillEntries(raw: unknown, source: string): readonly SkillEntry[] {
    const list =
      raw !== null && typeof raw === 'object' && !Array.isArray(raw) && 'skills' in raw
        ? (raw as { skills?: unknown }).skills
        : raw;
    if (list === undefined) {
      return [];
    }
    if (!Array.isArray(list)) {
      throw new ConfigError(
        KernelTexts.get('configError.normalizeSkillEntries.error.1', { arg0: String(source) }),
      );
    }
    const out: SkillEntry[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < list.length; i += 1) {
      const entry = list[i];
      const where = `${source}: skills[${i}]`;
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new ConfigError(KernelTexts.get('configError.normalizeSkillEntries.error.2', { arg0: String(where) }));
      }
      const obj = entry as Record<string, unknown>;
      const name = ConfigFieldGuard.requiredText(obj['name'], `${where}.name`);
      const description = ConfigFieldGuard.requiredText(obj['description'], `${where}.description`);
      const instructions = ConfigFieldGuard.requiredText(obj['instructions'], `${where}.instructions`);
      const tags = ConfigFieldGuard.readTags(obj['tags'], `${where}.tags`);
      const resources = ConfigFieldGuard.readTextArray(obj['resources'], `${where}.resources`);
      const exclusive = obj['exclusive'];
      if (exclusive !== undefined && typeof exclusive !== 'boolean') {
        throw new ConfigError(KernelTexts.get('configError.normalizeSkillEntries.error.3', { arg0: String(where) }));
      }
      if (seen.has(name)) {
        throw new ConfigError(KernelTexts.get('configError.normalizeSkillEntries.error.4', { arg0: String(source), arg1: String(name) }));
      }
      seen.add(name);
      out.push({
        name,
        description,
        instructions,
        ...(tags !== undefined ? { tags } : {}),
        ...(resources !== undefined ? { resources } : {}),
        ...(exclusive !== undefined ? { exclusive } : {}),
      });
    }
    return out;
  }

  /**
   * 严格校验已归一化配置的类型与枚举（未知 key 已在 normalize 阶段拦截）。
   *
   * @param cfg 已归一化的配置
   * @throws ConfigError 任一字段族校验失败（fail-closed）
   */
  public static validateConfig(cfg: FileConfig): void {
    for (const validate of fieldValidators()) validate(cfg);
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

  /** 从环境变量读取配置层（OMNIHARNESS_* 映射为标准 key，数字字段做 coerce）。 */
  public static readEnvConfig(): Partial<FileConfig> {
    const coerced: Record<string, unknown> = {};
    for (const [envKey, stdKey] of Object.entries(ENV_MAP)) {
      const rawValue = process.env[envKey];
      if (rawValue === undefined) continue;
      // 2026-11-11 审计 P2：空白值必须按「未设置」处理。旧实现只判 `!== ''`，
      // `OMNIHARNESS_MAX_STEPS=" "` 会走 `Number(' ') === 0`，而 `maxSteps=0` 的语义是
      // 「不限步数」——一个引号写歪的变量就把步数上限静默关掉了（env 还是最高层）。
      const value = rawValue.trim();
      if (value === '') continue;
      coerced[stdKey] = NUMBER_FIELDS.has(stdKey)
        ? ConfigError.parseEnvNumber(envKey, value)
        : value;
    }
    if (Object.keys(coerced).length === 0) {
      return {};
    }
    return ConfigError.normalizeConfig(coerced);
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
        KernelTexts.get('configError.readEnvConfig.text.1', { arg0: envKey, arg1: value }),
      );
    }
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) {
      throw new ConfigError(
        KernelTexts.get('configError.readEnvConfig.text.1', { arg0: envKey, arg1: value }),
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
      result = ConfigError.mergeLayer(result, layer as Record<string, unknown>);
    }
    // 2026-11-12 审计 P1（M53）：跨字段守卫必须在**合并产物**上复验——各层逐个通过
    // 验证不代表组合合法（user 层 sandbox=restricted + env 层 elevated=passthrough
    // 正是 2026-11-08 P1 守卫要拒的组合，逐层验证挡不住）。合并后校验失败即抛。
    const merged = result as FileConfig;
    ConfigError.validateConfig(merged);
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
          ? ConfigError.mergeLayer(current, value)
          : value;
    }
    return out;
  }

  /**
   * 读取工作区 bundle 补丁层目录（`.omniharness/bundle-patches/*.json`），合并为单一 config 覆盖层。
   *
   * 由 `bundle unpack` 写出（G-E 5.2/5.3），使「用户覆盖层叠在 base 之上」在运行时真正生效：
   * 在 `loadLayered` 中插入于 profile 层之后、环境变量层之前（权限：> profile，< 显式 env）。
   * 每个补丁按标准 key 严格校验——未知 key / 类型 / 枚举越界一律跳过并告警，绝不 brick 整个配置。
   */
  public static loadBundlePatchLayer(workspaceDir: string): Partial<FileConfig> {
    const dir = join(workspaceDir, '.omniharness', 'bundle-patches');
    if (!existsSync(dir)) {
      return {};
    }
    const out: Record<string, unknown> = {};
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.json')) {
        continue;
      }
      let data: { patches?: Array<{ key: string; value: unknown }> };
      try {
        data = JSON.parse(TextBom.strip(readFileSync(join(dir, file), 'utf8'))) as {
          patches?: Array<{ key: string; value: unknown }>;
        };
      } catch {
        process.stderr.write(KernelTexts.get('configError.loadBundlePatchLayer.text.1', { arg0: String(file) }));
        continue;
      }
      for (const patch of data.patches ?? []) {
        if (typeof patch.key !== 'string') {
          continue;
        }
        // 逐 key 归一化校验：合法则应用，非法（未知 key / 类型错 / 枚举越界）跳过并告警。
        //
        // F9（2026-10-11）：告警必须说出**为什么**被跳过 —— 此前这里是 `catch {}`，把原因整个吞掉，
        // 只剩"忽略非法配置项: x"，用户既不知道是拼错了键、还是类型/枚举不对，也拿不到合法键出口。
        // 现在把底层 `ConfigError` 的原文接上去（未知键那条已自带合法键清单）。
        try {
          // 2026-11-11 审计 P2：回写必须用**规范键**。校验走 `normalizeConfig` 会把别名
          // （`base_url` ⇒ `baseUrl`）改成规范键，旧实现却用原键取值 ⇒ 取回 undefined、
          // `mergeConfigs` 跳过 ⇒ 别名键补丁被静默丢弃（文件与启动日志都像已应用）。
          const canonicalKey = ConfigKeyAliases.canonical(patch.key);
          const single = ConfigError.normalizeConfig({ [canonicalKey]: patch.value });
          out[canonicalKey] = (single as Record<string, unknown>)[canonicalKey];
        } catch (error) {
          const reason = ErrorMessage.of(error);
          process.stderr.write(
            KernelTexts.get('configError.loadBundlePatchLayer.text.2', { arg0: String(patch.key), arg1: String(file), arg2: String(reason) }),
          );
        }
      }
    }
    return out as Partial<FileConfig>;
  }
}

/** 已知标准 key 全集（未知 key 一律报错）。 */
const KNOWN_KEYS: ReadonlySet<string> = new Set<string>([
  ...Object.keys(ENUM_VALUES),
  ...STRING_FIELDS,
  ...NUMBER_FIELDS,
  ...BOOLEAN_FIELDS,
  'mcpServers',
  'elevatedSandbox',
  'longTermMemoryKeyFile',
  'modelRouter',
  'providerKeys',
  'providerKeysDpapi',
  'workspaces',
  'permission',
  'ssrfPolicy',
  // 运维限制段（2026-10-30 数据化）：`limits.http` / `limits.preview` 的超时/连接数/体积上限。
  // 出厂值在 `defaults/limits.json`；本键只承载用户覆盖。
  'limits',
  'providerPresets',
  'evolutionRlvr',
  'skills',
  'capability',
  // decisionEngine 段（Laya 战略线）：本地 System-1 类型化决策。此前该 key **不在白名单**，
  // 也没有 `FileConfig` 字段 ⇒ 写进 omniharness.json 会被「未知配置项」直接拒绝（无用户面入口），
  // 只能编程注入；而编程注入的部署里 mode 从没被打开过 ⇒ 引擎恒不构造。这一段补齐配置面。
  'decisionEngine',
  // media 段（M22 迁回）：ffmpeg/ffprobe 显式路径等（`MediaAnalysisConfig`）。
  'media',
  // 插话词表段（2026-11-07 配置化）：打断词 / 关联词 / 确认句正则 / 停用词 / 判定旋钮。
  // 出厂词表在 `defaults/interjection.json`；本键只承载用户覆盖（逐键替换，缺省回落出厂值）。
  'interjection',
  // 校准自主性段（M45）：共形风险控制的 α 预算与最小校准量。缺省 off（放权是风险面）。
  'calibratedAutonomy',
  // 检索供给段（M60）：推入式会话历史检索供给。缺省 off（新增注意力面，显式开启）。
  'retrievalContext',
  // 语义召回段（M61）：嵌入适配器构造开关。缺省 off（可选依赖 + 本地 ONNX 权重，显式开启）。
  'semanticRecall',
  // 上下文工程策略段（M63）：降档阶梯声明式面。缺省两级全关（当前行为显式快照）。
  'contextPolicy',
  // 确定性读缓存段（M56 文件面补齐，alpha.21）：此前只有编程入口。
  'toolCache',
  // 能力数据流防火墙段（M59 文件面补齐，alpha.21）：此前只有编程入口。
  'capflow',
  // 2026-11-11 审计 P1：`rbac` / `plugin` 在 FileConfig **声明**、两侧校验器**注册**、
  // 组合根与信任闸**消费**，却唯独不在 KNOWN_KEYS——文件层白名单把它们当未知键整体
  // 拒绝（「声明支持、校验拒绝」，与 plan/llamacpp 同型事故复发）。
  'rbac',
  'plugin',
]);

/**
 * 合法键提示里最多列几项（F9）：键表有数十项，全塞进一行启动告警会淹掉真正有用的那句；
 * 故只列前 N 项 + 总数 + 示例配置出口（示例里的键逐条合法，由判据钉住）。
 */
const LEGAL_KEY_HINT_LIMIT = 12;

/**
 * 沙箱档位强弱排序（数值越大越严；2026-11-08 审计 P1）。
 *
 * `passthrough` 全放行 < `policy` 黑名单（非隔离）< `restricted`（写限工作区 + 网络/提权
 * 黑名单）< OS 级隔离档（内核/系统调用强制）。仅用于「提权不得弱于基础」这一条跨字段判定。
 */
const SANDBOX_STRENGTH: Readonly<Record<string, number>> = {
  passthrough: 0,
  policy: 1,
  restricted: 2,
  'windows-native': 3,
  landlock: 3,
  seatbelt: 3,
  bwrap: 3,
  unshare: 3,
  'wsl-bwrap': 3,
  container: 3,
};

/** 环境变量前缀与映射（OMNIHARNESS_MODEL → model）。 */
const ENV_MAP: Readonly<Record<string, string>> = {
  OMNIHARNESS_MODEL_ADAPTER: 'modelAdapter',
  OMNIHARNESS_BASE_URL: 'baseUrl',
  OMNIHARNESS_API_KEY: 'apiKey',
  OMNIHARNESS_MODEL: 'model',
  OMNIHARNESS_STORAGE_ADAPTER: 'storageAdapter',
  OMNIHARNESS_STORAGE_DIR: 'storageDir',
  OMNIHARNESS_APPROVAL: 'approval',
  OMNIHARNESS_REASONING: 'reasoning',
  OMNIHARNESS_SANDBOX: 'sandbox',
  OMNIHARNESS_ESCALATION: 'escalation',
  OMNIHARNESS_ELEVATED_SANDBOX: 'elevatedSandbox',
  OMNIHARNESS_WORKSPACE: 'workspace',
  OMNIHARNESS_MAX_STEPS: 'maxSteps',
};

const fieldValidators = (): ReadonlyArray<(cfg: FileConfig) => void> => [
  ConfigFieldGuard.validateEnumFields,
  ConfigFieldGuard.validateStringFields,
  ConfigFieldGuard.validateNumberFields,
  ConfigFieldGuard.validateBooleanFields,
  ConfigError.validateMcpServers,
  ConfigError.validateWorkspaces,
  ConfigError.validateModelRouter,
  ConfigError.validateProviderKeys,
  ConfigError.validateSkills,
  // 跨字段：提权档不得弱于基础档（2026-11-08 审计 P1，fail-closed）。
  ConfigError.validateSandboxEscalation,
  // permission 段（A2）：校验逻辑在独立类内（避免本文件越「一文件一类」红线），
  // 此处以箭头注册项接入——抛出统一以 ConfigError 表达，保证 fail-closed 语义一致。
  (cfg: FileConfig): void => {
    const message = permissionConfigValidator.validate(cfg);
    if (message !== undefined) throw new ConfigError(message);
  },
  // ssrfPolicy 段（2026-09-22）：SSRF 策略表配置化——元数据主机 / 内网域名后缀 / IPv4 网段。
  // 校验与运行时解析器同源（`resolveSsrfPolicy`），非法条目一律拒绝而非静默丢弃。
  (cfg: FileConfig): void => {
    const message = ssrfPolicyValidator.validate(cfg);
    if (message !== undefined) throw new ConfigError(message);
  },
  // providerPresets 段（2026-09-22 第二轮）：厂商目录覆盖——按 id 整条替换内建预设 / 新 id 追加。
  // 校验与运行时求解器同源（`providerPresets.resolve`），非法条目一律拒绝而非静默丢弃。
  (cfg: FileConfig): void => {
    const message = providerPresetValidator.validate(cfg);
    if (message !== undefined) throw new ConfigError(message);
  },
  // limits 段（2026-10-30 数据化）：与解析器同源校验；未知段/键、非整数、越界一律拒绝启动。
  (cfg: FileConfig): void => {
    const message = limitsConfigValidator.validate(cfg);
    if (message !== undefined) throw new ConfigError(message);
  },
  // capability 段（Wave B · ADR-0009 统一资产协议）：只拦「写错了」——未知子键 / 类型不符 /
  // 档位枚举越界。**落在安全档位上的静默忽略代价最高**（写了 `isolationDefault` 少个 s 会让人
  // 以为隔离已收紧），故本段与 media 同档严格。
  (cfg: FileConfig): void => {
    const message = CapabilityConfigValidator.validate(cfg);
    if (message !== undefined) throw new ConfigError(message);
  },
  // rbac 段（F3 RBAC-lite）：与 capability 同档严格——写错角色名或把 mutating 写成字符串会让人
  // 以为「权限已收紧」，而安全档位上的静默忽略代价最高（同 capability 段的理由）。
  (cfg: FileConfig): void => {
    const message = RbacConfigValidator.validate(cfg);
    if (message !== undefined) throw new ConfigError(message);
  },
  // decisionEngine 段（Laya 战略线）：只拦「写错了」（未知 key / 类型 / 模式枚举）。
  // 这一段尤其不能静默忽略：它是本仓「声明未接线」事故的原点——配置写错 = 引擎恒不构造，
  // 而引擎全程 fail-open ⇒ 连一行告警都不会有。
  (cfg: FileConfig): void => {
    const message = decisionEngineConfigValidator.validate(cfg);
    if (message !== undefined) throw new ConfigError(message);
  },
  // media 段（M22 迁回）：只拦「写错了」——未知 key / 类型不符；数值越界由 MediaConfigResolver
  // 收敛并在工具输出回显（与 capability/rbac 同档严格：静默忽略会让人以为媒体行为已收紧）。
  (cfg: FileConfig): void => {
    const message = mediaConfigValidator.validate(cfg);
    if (message !== undefined) throw new ConfigError(message);
  },
  // plugin 段（M22 迁回）：只拦「写错了」——未知 key / 类型 / 权限值域；权限白名单写错会
  // 让人以为插件能力已收紧，静默忽略代价最高（同 media 段的理由）。
  (cfg: FileConfig): void => {
    const message = pluginConfigValidator.validate(cfg);
    if (message !== undefined) throw new ConfigError(message);
  },
  // interjection 段（2026-11-07）：插话词表配置化——打断词 / 关联词 / 确认句正则 / 停用词 /
  // 判定旋钮。校验与运行时解析器同源（`InterjectionLexicon.resolve`），非法条目一律拒绝而非
  // 静默用默认值顶替（空打断词表等于关掉「算了/停止」判定，用户会以为还在）。
  (cfg: FileConfig): void => {
    const message = interjectionConfigValidator.validate(cfg);
    if (message !== undefined) throw new ConfigError(message);
  },
  // calibratedAutonomy 段（M45）：共形放权的 α 预算与最小校准量。α 越界/非法键一律拒绝——
  // 放权面写错配置等于「以为有保证实际没有」，与 ssrfPolicy 同档严格。
  (cfg: FileConfig): void => {
    const message = CalibratedAutonomyConfigValidator.validate(cfg);
    if (message !== undefined) throw new ConfigError(message);
  },
  // retrievalContext 段（M60）：检索供给的 mode 枚举与预算上界。非法键/越界一律拒绝——
  // 预算上界写错等于「以为有界实际无界」，与 calibratedAutonomy 同档严格。
  (cfg: FileConfig): void => {
    const message = RetrievalContextConfigValidator.validate(cfg);
    if (message !== undefined) throw new ConfigError(message);
  },
  // semanticRecall 段（M61）：嵌入适配器开关。非法键/枚举一律拒绝——开关写错等于
  // 「以为混合检索在位实际 BM25-only」，降档必须在诊断里如实呈现而非靠运气。
  (cfg: FileConfig): void => {
    const message = SemanticRecallConfigValidator.validate(cfg);
    if (message !== undefined) throw new ConfigError(message);
  },
  // contextPolicy 段（M63）：降档阶梯。非法键/非布尔一律拒绝——阶梯写错等于
  // 「以为降档会收紧实际没有」，放权/收紧面与 calibratedAutonomy 同档严格。
  (cfg: FileConfig): void => {
    const message = ContextPolicyConfigValidator.validate(cfg);
    if (message !== undefined) throw new ConfigError(message);
  },
  // toolCache 段（M56 文件面补齐，alpha.21）：读缓存开关与 LRU 上限。非法键/类型一律拒绝——
  // 缓存开关写错会让「以为在读缓存实际每次落盘」或反之，属行为面配置，与其余段同档严格。
  (cfg: FileConfig): void => {
    const message = ToolCacheConfigValidator.validate(cfg);
    if (message !== undefined) throw new ConfigError(message);
  },
  // capflow 段（M59 文件面补齐，alpha.21）：三态模式与自定义策略路径。枚举/类型写错一律拒绝——
  // 把 enforce 写成原样放行 = 安全面静默失效，必须 fail-closed。
  (cfg: FileConfig): void => {
    const message = CapFlowConfigValidator.validate(cfg);
    if (message !== undefined) throw new ConfigError(message);
  },
];

/**
 * 配置**字段级**守卫（与 `ConfigError` 同模块：错误类型与校验器相互引用，拆文件会形成运行时环）。
 *
 * 字段策略数据在 `configFieldSpecs.ts`，本类只保留校验动作；域校验仍留在 `ConfigError`，
 * 后续可按域继续拆。
 */
export class ConfigFieldGuard {
  private constructor() {}

  /**
   * 枚举字段校验。
   * @param cfg 文件配置。
   * @throws ConfigError 越界/非字符串时抛出。
   */
  public static validateEnumFields(cfg: FileConfig): void {
    for (const [field, allowed] of Object.entries(ENUM_VALUES)) {
      const value = (cfg as Record<string, unknown>)[field];
      if (value === undefined) {
        continue;
      }
      if (typeof value !== 'string' || !allowed.includes(value)) {
        throw new ConfigError(
          KernelTexts.get('configError.validateEnumFields.error.1', {
            arg0: String(field),
            arg1: String(value),
            arg2: String(allowed.join(' | ')),
          }),
        );
      }
    }
  }

  /**
   * 字符串字段校验。
   * @param cfg 文件配置。
   * @throws ConfigError 非字符串时抛出。
   */
  public static validateStringFields(cfg: FileConfig): void {
    for (const field of STRING_FIELDS) {
      const value = (cfg as Record<string, unknown>)[field];
      if (value === undefined) {
        continue;
      }
      if (typeof value !== 'string') {
        throw new ConfigError(
          KernelTexts.get('configError.validateStringFields.error.1', {
            arg0: String(field),
            arg1: String(typeof value),
          }),
        );
      }
    }
  }

  /**
   * 数字字段校验（个别字段允许 0）。
   * @param cfg 文件配置。
   * @throws ConfigError 非有限数/越界时抛出。
   */
  public static validateNumberFields(cfg: FileConfig): void {
    for (const field of NUMBER_FIELDS) {
      const value = (cfg as Record<string, unknown>)[field];
      if (value === undefined) {
        continue;
      }
      // 个别字段 0 是**合法语义**（maxSteps：0 = 不限步数），不能按「必须为正数」一刀切。
      const allowZero = ZERO_ALLOWED_FIELDS.has(field);
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        (allowZero ? value < 0 : value <= 0)
      ) {
        throw new ConfigError(
          KernelTexts.get('configError.validateNumberFields.error.1', {
            arg0: String(field),
            arg1: String(
              allowZero
                ? KernelTexts.get('configError.validateNumberFields.text.1')
                : KernelTexts.get('configError.validateNumberFields.text.2'),
            ),
            arg2: String(value),
          }),
        );
      }
      // 2026-11-12 审计 P2（M53）：比例字段必须落在 (0,1]——costBudgetSoftRatio=5
      // 此前通过启动校验，再被 CostBudget.normalizeSoftRatio **静默压回 0.8**（钱安全
      // 旋钮上的静默改值正是 fail-open 窗口）。
      if (field === 'costBudgetSoftRatio' && value > 1) {
        throw new ConfigError(
          KernelTexts.get('configError.validateNumberFields.error.2', { arg0: String(value) }),
        );
      }
    }
  }

  /**
   * 布尔字段校验。
   * @param cfg 文件配置。
   * @throws ConfigError 非布尔时抛出。
   */
  public static validateBooleanFields(cfg: FileConfig): void {
    for (const field of BOOLEAN_FIELDS) {
      const value = (cfg as Record<string, unknown>)[field];
      if (value === undefined) {
        continue;
      }
      if (typeof value !== 'boolean') {
        throw new ConfigError(
          KernelTexts.get('configError.validateBooleanFields.error.1', {
            arg0: String(field),
            arg1: String(typeof value),
          }),
        );
      }
    }
  }

  /**
   * 必填文本（非空字符串）。
   * @param value 原始值。
   * @param where 位置描述（错误信息用）。
   * @returns 原文本。
   * @throws ConfigError 非字符串或空串时抛出。
   */
  public static requiredText(value: unknown, where: string): string {
    if (typeof value !== 'string' || value.trim() === '') {
      throw new ConfigError(
        KernelTexts.get('configError.requiredText.error.1', { arg0: String(where) }),
      );
    }
    return value;
  }

  /**
   * 可选标签数组（字符串数组）。
   * @param value 原始值。
   * @param where 位置描述。
   * @returns 标签数组或 undefined。
   * @throws ConfigError 非字符串数组时抛出。
   */
  public static readTags(value: unknown, where: string): readonly string[] | undefined {
    return ConfigFieldGuard.readTextArray(value, where);
  }

  /**
   * 可选文本数组（字符串数组）。
   * @param value 原始值。
   * @param where 位置描述。
   * @returns 文本数组或 undefined。
   * @throws ConfigError 非字符串数组时抛出。
   */
  public static readTextArray(value: unknown, where: string): readonly string[] | undefined {
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
      throw new ConfigError(
        KernelTexts.get('configError.readTextArray.error.1', { arg0: String(where) }),
      );
    }
    return value as readonly string[];
  }
}
