import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Shape } from '../../../foundation/shape/shape.ts';
import type { FlagSetRule } from "./dangerousCommands/flagSetRule.ts";
import type { DangerousRules } from "./dangerousCommands/dangerousRules.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/**
 * 旗标别名形状：长旗标 `--recursive`（精确匹配）或短旗标 `-r`（按字母包含匹配，
 * 使 `-rf` / `-fr` 同时体现 r 与 f）。
 */
const FLAG_ALIAS_SHAPE = Shape.matching(/^(?:--[a-z][a-z-]*|-[a-zA-Z])$/u);

/** 单条结构层规则形状（`all` 非空由语义复核补足）。 */
const FLAG_SET_SHAPE = Shape.objectOf({
  command: Shape.matching(/^\S+$/u),
  label: Shape.matching(/^\S+$/u),
  all: Shape.arrayOf(Shape.arrayOf(FLAG_ALIAS_SHAPE)),
});

/** 单一真源整体形状（`comment` 等说明字段不核也不拒）。 */
const RULES_SHAPE = Shape.objectOf({
  patterns: Shape.arrayOf(Shape.matching(/\S/u)),
  flagSets: Shape.arrayOf(FLAG_SET_SHAPE),
});

/**
 * 危险命令规则的单一真源加载器。
 *
 * 规则定义在仓库内唯一的 `dangerous-commands.json`（与 Rust 内核
 * `crates/attestkern-core/src/sandbox.rs` 经 `build.rs` 读取的是同一份文件）。本适配器在加载时读取该
 * JSON：
 *  - `patterns`：一组「规范化后的子串短语」（大小写不敏感、空白已折叠、`|` 两侧空格已去）；
 *  - `flagSets`：结构层旗标集（集合语义，外层 AND、内层 OR）。
 *
 * 匹配时先对命令做相同规范化，再依次判定短语层、结构层。
 *
 * ⚠️ 单一真源纪律：规则只改 `dangerous-commands.json`，绝不同时手写两份。双表腐化正是审计 §5 项 #18 的修复对象。
 */
export class DangerousCommands {
  /** 默认危险模式（规范化子串短语）。 */
  private readonly patterns: readonly string[];

  /** 结构层旗标集规则（来自单一真源的 `flagSets`）。 */
  private readonly flagSets: readonly FlagSetRule[];

  /**
   * 构造时从单一真源 JSON 载入规则；JSON 缺失 / 非法 / 结构不符即抛错（fail-closed）。
   */
  public constructor() {
    const rules = DangerousCommands.loadRules();
    this.patterns = rules.patterns;
    this.flagSets = rules.flagSets;
  }

  /**
   * 默认危险模式列表（规范化子串短语，大小写不敏感）。
   * @returns 覆盖 Windows/Unix 常见破坏性命令的子串短语数组。
   */
  public defaults(): readonly string[] {
    return this.patterns;
  }

  /**
   * 规范化命令：小写 + 折叠空白 + 去除管道两侧空格（与 Rust `normalize` 完全一致）。
   * @param command 原始命令串（非字符串按空串处理，避免上游传入 undefined/null 时抛异常）。
   * @returns 规范化后的命令串。
   */
  public normalize(command: unknown): string {
    if (typeof command !== 'string') {
      return '';
    }
    const lowered = command.toLowerCase();
    const collapsed = lowered.split(/\s+/).join(' ').trim();
    // 2026-11-12 审计 P2（M52）：补管道邻接折叠（`a| sh` 旧实现不折叠 ⇒ 短语 `|sh` 漏检）。
    // 语义边界：TS 侧比 Rust 共享真源**更严**（多拦不漏拦，安全侧偏差）；跨仓对账只锁
    // patterns/flagSets 表，normalize 的此差异已在 docs/BOUNDARY.md 登记。
    // 2026-11-13 二轮审查 P3：单个 `\s*\|\s*` 折叠已覆盖 ` | `（双 replace 冗余删）。
    return collapsed.replace(/\s*\|\s*/g, '|');
  }

  /**
   * 判定命令是否命中危险规则；命中返回匹配到的规则标签，否则 null。
   *
   * 判定分两层（2026-11-08 审计 P1-3）：
   *  1. **短语层**：`dangerous-commands.json#patterns` 的规范化子串（与 Rust 内核同源）；
   *  2. **结构层**：`dangerous-commands.json#flagSets` 的旗标集判定（如 `rm` 的递归 + 强制
   *     同时出现即命中，与书写顺序/长短选项无关）。
   *
   * 为什么需要第二层：短语表只能枚举字面顺序（`rm -rf` / `rm -fr` / `rm -r -f` …），
   * `rm -f -r`、`rm --recursive -f`、`rm -r --force` 这类等价写法全部漏网。旗标是**集合语义**，
   * 用数据表枚举排列必然漏，故在匹配器里按 argv 旗标集判定（fail-closed：多拦不算错）。
   * @param command 待检查命令。
   * @param extraPatterns 额外危险子串短语（用户/适配器补充，可选）。
   * @returns 命中的短语或结构层标签（如 `rm(recursive+force)`）；未命中为 null。
   */
  public match(command: string, extraPatterns: readonly string[] = []): string | null {
    const normalized = this.normalize(command);
    // shell 转义形态：cmd 的 ^ 与 POSIX 反斜杠。先还原再匹配（fail-closed：多拦不算错）。
    const deescaped = normalized.replace(/\^(?=.)/gu, '').replace(/\\(?=.)/gu, '');
    // 引号包裹程序名（`"rm" -rf` / `'del' /s /q`）在 cmd 与 bash 里都会正常执行，
    // 但不剥引号时短语层与命令词层都匹配不到——两个引号字符即可绕过整个黑名单。
    // 去引号视图只用于**多拦**方向；代价是参数里的危险短语也会被拦（fail-closed 取舍）。
    const unquoted = normalized.replace(/["']/gu, '');
    const views = [...new Set([normalized, deescaped, unquoted])];
    for (const pattern of [...this.patterns, ...extraPatterns]) {
      if (views.some((view) => view.includes(pattern))) {
        return pattern;
      }
    }
    for (const view of [normalized, deescaped, unquoted]) {
      const structured = this.matchFlagSets(view);
      if (structured !== null) return structured;
    }
    return null;
  }

  /**
   * 结构层判定：逐条旗标集规则试算，命中即返回规则标签。
   * @param normalized `normalize` 之后的命令串（小写、空白已折叠）。
   * @returns 命中规则的静态标签；未命中为 null。
   */
  private matchFlagSets(normalized: string): string | null {
    for (const rule of this.flagSets) {
      if (DangerousCommands.hitsFlagSet(normalized, rule)) {
        return rule.label;
      }
    }
    return null;
  }

  /**
   * 某条旗标集规则是否命中：命令词在段内出现，且 `all` 的每个「或」组都被至少一个旗标满足。
   *
   * 按 shell 分隔符切段（`;` `&` `|` 换行）；不解析引号——宁可多拦，不可漏拦。
   * 只取命令词之后的旗标，`--` 之后一律视为路径（`rm -- -rf` 的 `-rf` 不是旗标）。
   * @param normalized 规范化命令串。
   * @param rule 待试算的旗标集规则。
   * @returns 规则命中时为 true。
   */
  private static hitsFlagSet(normalized: string, rule: FlagSetRule): boolean {
    for (const segment of normalized.split(/[;&|\n]+/u)) {
      const tokens = segment
        .trim()
        .split(/\s+/u)
        // 引号不参与程序词/旗标判定：`"rm" -rf` 与 `rm -rf` 是同一命令。
        .map((token) => token.replace(/["']/gu, ''))
        .filter((token) => token !== '');
      const commandIndex = tokens.findIndex((token) =>
        DangerousCommands.isCommandWord(token, rule.command),
      );
      if (commandIndex === -1) {
        continue;
      }
      const flags = DangerousCommands.flagTokens(tokens.slice(commandIndex + 1));
      const hit = rule.all.every((group) =>
        flags.some((flag) => group.some((alias) => DangerousCommands.isFlagAlias(flag, alias))),
      );
      if (hit) {
        return true;
      }
    }
    return false;
  }

  /**
   * 收集命令词之后的旗标 token（到 `--` 为止；只看以 `-` 开头的 token）。
   * @param args 命令词之后的 token 序列。
   * @returns 旗标 token 列表。
   */
  private static flagTokens(args: readonly string[]): readonly string[] {
    const flags: string[] = [];
    for (const token of args) {
      if (token === '--') {
        break;
      }
      if (token.startsWith('-')) {
        flags.push(token);
      }
    }
    return flags;
  }

  /**
   * 是否为命令词：`rm` 本身，或带路径前缀的形态（`/bin/rm`、`C:\bin\rm`）。
   *
   * 2026-11-12 审计 P1（M52）：命令替换形态 `$(rm …)` / `` `rm …` `` 的命令词粘在
   * 替换前缀里（token 是 `$(rm`），分段层切不开（`(` 不是分隔符）⇒ 结构层对
   * `echo $(rm -f -r /)` 漏检；而短语层只枚举字面顺序，`rm -f -r` 正是结构层
   * 存在的理由。收紧：token 以 `$(<cmd>` 结尾、或反引号包裹 `<cmd>` 结尾同样算命令词。
   * @param token 待检查 token（已小写）。
   * @param command 规则里的命令词（已小写）。
   * @returns 是命令词时为 true。
   */
  private static isCommandWord(token: string, command: string): boolean {
    if (token === command || token.endsWith(`/${command}`) || token.endsWith(`\\${command}`)) {
      return true;
    }
    return (
      token.endsWith(`$(${command}`) ||
      token.endsWith(`\`${command}`) ||
      token.endsWith(`(${command}`)
    );
  }

  /**
   * 旗标是否满足某个别名：长旗标精确相等；短旗标要求 token 含该字母（`-rf` 同时含 r/f）。
   * @param flag 旗标 token（已小写）。
   * @param alias 规则里的别名（大小写不敏感）。
   * @returns 满足别名时为 true。
   */
  private static isFlagAlias(flag: string, alias: string): boolean {
    const loweredAlias = alias.toLowerCase();
    if (loweredAlias.startsWith('--')) {
      return flag === loweredAlias;
    }
    const short = loweredAlias.slice(1);
    return flag.startsWith('-') && !flag.startsWith('--') && flag.includes(short);
  }

  /**
   * 从单一真源 JSON 读取并校验规则。
   * @returns 已校验的短语表与旗标集。
   * @throws Error 文件不可读、非法 JSON 或结构不符时抛出（fail-closed）。
   */
  private static loadRules(): DangerousRules {
    const here = dirname(fileURLToPath(import.meta.url));
    const jsonPath = join(here, 'dangerous-commands.json');
    const raw = readFileSync(jsonPath, 'utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `危险命令表不是合法 JSON：${String(jsonPath)}（${String(error)}）`);
    }
    return DangerousCommands.parseRules(parsed, jsonPath);
  }

  /**
   * 结构复核：形状守卫 + 语义复核（`flagSets` 不得出现空组）。
   * @param parsed `JSON.parse` 的未知值。
   * @param jsonPath 数据文件路径（错误信息定位用）。
   * @returns 已收窄的规则。
   * @throws Error 结构非法或存在空旗标组时抛出（fail-closed）。
   */
  private static parseRules(parsed: unknown, jsonPath: string): DangerousRules {
    if (!RULES_SHAPE(parsed)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 
        `危险命令表结构非法：${String(jsonPath)}（需 patterns: string[] 与 flagSets: { command, label, all: string[][] }[]）`,
      );
    }
    const hasEmptyGroup = parsed.flagSets.some(
      (rule) => rule.all.length === 0 || rule.all.some((group) => group.length === 0),
    );
    if (hasEmptyGroup) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, `危险命令表的 flagSets 存在空旗标组（fail-closed，拒绝加载）：${String(jsonPath)}`);
    }
    return parsed;
  }
}

/** 默认实例（无状态、可并发复用，调用点以 `dangerousCommands.xxx` 零构造复用）。 */
export const dangerousCommands = new DangerousCommands();
