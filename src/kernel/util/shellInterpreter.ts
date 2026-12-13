/**
 * 宿主脚本解释器清单（**单一来源**）。
 *
 * 为什么要有本类（2026-12-12 CR4/R3-U5）：
 * 1. `TurnDiffHooks.classifyShell` 需要知道「这条 shell 命令里有解释器」——解释器一律按
 *    「可能写盘」处理，否则 `bash build.sh` / `powershell -c "Remove-Item dist"` 会被判只读，
 *    回合 diff 与完成闸门都当成「没改过文件」；
 * 2. `ShellCommandPolicy` 需要知道「解释器包裹后的实际命令」——`cmd /c curl …`、
 *    `powershell -Command "Remove-Item …"`、`(del /s /q x)` 必须按其**内层**程序判定，
 *    否则只审外层程序名，一行包裹即可绕过 deny/allow 与网络外联名单。
 *
 * 两处若各写一份名字表，任何一边新增解释器都会留下静默缺口（正是本仓「同类逻辑出现第二份
 * 即抽共享类」要防的形态），故名字、求值旗标与包裹拆解都收在这里。
 */
/**
 * shell 解释器/启动器名单与解包（命令策略与回合 diff 共用同一份名字表）。
 */
export class ShellInterpreter {
  /**
   * 解释器程序名（已归一化：小写、无平台扩展名）。
   *
   * `node` / `python` 不在本表：`TurnDiffHooks` 对它们的判据需要区分「脚本执行」与
   * `node --version` 这类只读调用（`(?!-)`），由该处单独处理。
   */
  public static readonly NAMES: ReadonlySet<string> = new Set([
    'powershell',
    'pwsh',
    'cmd',
    'bash',
    'sh',
    'zsh',
    'ksh',
    'fish',
    'ruby',
    'perl',
    'deno',
    'bun',
    'java',
    'go',
    'cargo',
    'make',
    'msbuild',
    'dotnet',
    'cmake',
  ]);

  /**
   * 文本里是否出现解释器（由 {@link ShellInterpreter.NAMES} 生成，杜绝第二份名单）。
   * 无 `g` 标志：`test` 不持有 lastIndex，可安全复用于任意多次调用。
   */
  public static readonly TEXT_PATTERN: RegExp = new RegExp(
    `\\b(?:${[...ShellInterpreter.NAMES].join('|')})\\b`,
    'iu',
  );

  /** 解释器「后随一段命令文本」的旗标（`cmd /c`、`bash -c`、`pwsh -Command`…）。 */
  private static readonly EVAL_FLAGS: ReadonlySet<string> = new Set([
    '/c',
    '/k',
    '-c',
    '-e',
    '-command',
    '--command',
    '--eval',
    '-encodedcommand',
    '-enc',
  ]);

  /** 聚合短旗标里 `e` 也表示「后随代码」的解释器（`perl -pe` / `ruby -pe` / `deno -ep`）。 */
  private static readonly E_CLUSTER_INTERPRETERS: ReadonlySet<string> = new Set([
    'perl',
    'ruby',
    'deno',
    'bun',
  ]);

  /**
   * 启动器解包规格（`env curl` / `timeout 5 curl` / `xargs curl` …）。
   *
   * 这些程序本身不执行业务动作，只把命令转交出去；只审外层名字等于把 deny/allow
   * 名单整层绕过。表是数据，新增启动器只改这里，不在判定分支里加 if。
   */
  private static readonly LAUNCHERS: Readonly<Record<string, {
    readonly valueFlags: readonly string[];
    readonly operands: number;
    readonly numericOperand?: boolean;
  }>> = {
    busybox: { valueFlags: [], operands: 0 },
    chrt: {
      valueFlags: ['-p', '--pid', '-T', '-D', '-P', '-R', '-F', '-B', '-E', '-I', '-S', '-O'],
      operands: 1,
      numericOperand: true,
    },
    command: { valueFlags: [], operands: 0 },
    doas: { valueFlags: ['-u', '-C'], operands: 0 },
    env: { valueFlags: ['-u', '--unset', '-C', '--chdir'], operands: 0 },
    ionice: { valueFlags: ['-c', '--class', '-n', '--classdata', '-p', '--pid'], operands: 0 },
    nice: { valueFlags: ['-n', '--adjustment'], operands: 1, numericOperand: true },
    nohup: { valueFlags: [], operands: 0 },
    setsid: { valueFlags: [], operands: 0 },
    stdbuf: { valueFlags: ['-i', '-o', '-e', '--input', '--output', '--error'], operands: 0 },
    sudo: {
      valueFlags: ['-u', '-g', '-p', '-C', '-h', '-r', '-t', '-U', '-T'],
      operands: 0,
    },
    timeout: { valueFlags: ['-s', '--signal', '-k', '--kill-after'], operands: 1 },
    xargs: { valueFlags: [], operands: 0 },
  };

  /** 解包递归深度上限（包裹可以套包裹；超过即停止，交给上层按最外层判定）。 */
  public static readonly MAX_UNWRAP_DEPTH = 3;

  /** Windows 可执行扩展名（归一化程序名时剥离）。 */
  private static readonly WIN_EXEC_EXT: RegExp = /\.(exe|cmd|bat|com|ps1)$/iu;

  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 归一化程序名：去括号/引号包裹、取路径末段、去 Windows 可执行扩展名、转小写。
   *
   * @param raw 原始程序名（可能带路径、扩展名、`(`/`)` 或引号）。
   * @returns 归一化名称（无法识别时为空串）。
   */
  public static normalizeProgram(raw: string): string {
    const parts = raw.split(/[\\/]/u);
    // split 至少返回一段（可能为空串），末段必然存在。
    const base = parts[parts.length - 1] as string;
    return base
      .replace(/^[("']+/u, '')
      .replace(/[)"']+$/u, '')
      .replace(ShellInterpreter.WIN_EXEC_EXT, '')
      .toLowerCase();
  }

  /**
   * 文本里是否出现解释器（粗分类，供回合 diff 使用）。
   * @param text 命令文本。
   * @returns 出现任一解释器时为 true。
   */
  public static appearsIn(text: string): boolean {
    return ShellInterpreter.TEXT_PATTERN.test(text);
  }

  /**
   * 该名称是否是解释器。
   * @param normalized 已归一化的程序名。
   * @returns 是解释器时为 true。
   */
  public static isInterpreter(normalized: string): boolean {
    return ShellInterpreter.NAMES.has(normalized);
  }

  /**
   * 把命令段按空白切成 token（引号内的空白不切分、引号本身不保留）。
   *
   * @param text 命令段。
   * @returns token 列表（空 token 被丢弃）。
   */
  public static tokensOf(text: string): string[] {
    const out: string[] = [];
    let current = '';
    let quote = '';
    for (const ch of text) {
      if (quote !== '') {
        if (ch === quote) {
          quote = '';
        } else {
          current += ch;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (/\s/u.test(ch)) {
        if (current !== '') {
          out.push(current);
          current = '';
        }
        continue;
      }
      current += ch;
    }
    if (current !== '') {
      out.push(current);
    }
    return out;
  }

  /**
   * 取命令段**被包裹的内层命令**（括号分组 / 解释器求值旗标）。
   *
   * @param segment 单个命令段（已由 `ShellCommandParser` 按分隔符切开）。
   * @returns 内层命令文本；该段不是包裹形态时为 undefined。
   */
  public static wrapperInnerOf(segment: string): string | undefined {
    const trimmed = segment.trim();
    // ① 括号分组：`(del /s /q x)`（cmd.exe 语法）——内层仍是完整命令。
    if (trimmed.startsWith('(') && trimmed.endsWith(')') && trimmed.length > 2) {
      const inner = trimmed.slice(1, -1).trim();
      return inner === '' ? undefined : inner;
    }
    // ② 解释器求值旗标：`cmd /c …` / `bash -c …` / `pwsh -Command …`。
    const tokens = ShellInterpreter.tokensOf(trimmed);
    const head = tokens[0] === undefined ? '' : ShellInterpreter.normalizeProgram(tokens[0]);
    if (!ShellInterpreter.isInterpreter(head)) {
      return ShellInterpreter.launcherInnerOf(tokens);
    }
    const flagIndex = tokens.findIndex(
      (token, index) => index > 0 && ShellInterpreter.isEvalFlag(head, token),
    );
    if (flagIndex < 0) {
      return undefined;
    }
    const inner = tokens.slice(flagIndex + 1).join(' ').trim();
    return inner === '' ? undefined : inner;
  }

  /**
   * 是否「后随一段命令文本」的求值旗标。
   *
   * 除整词表外，还要识别**聚合短旗标**：`bash -lc 'curl …'`、`perl -pe '…'` 是常见写法，
   * 旧实现按整词匹配 `-c`/`-e`，聚合形态一个都不命中 ⇒ 内层程序（与网络名单）整层绕过。
   * `e` 只在 perl/ruby/node 等「e 表示代码」的解释器上生效，避免 `java -ea` 被误判。
   * @param head 已归一化的解释器名。
   * @param token 命令段 token。
   * @returns 是求值旗标时为 true。
   */
  private static isEvalFlag(head: string, token: string): boolean {
    const lower = token.toLowerCase();
    if (ShellInterpreter.EVAL_FLAGS.has(lower)) return true;
    if (!/^-[a-z]{2,4}$/u.test(lower)) return false;
    if (lower.includes('c')) return true;
    return ShellInterpreter.E_CLUSTER_INTERPRETERS.has(head) && lower.includes('e');
  }

  /**
   * 取启动器转交的内层命令（`env` / `command` / `nohup` / `timeout` / `nice` / `xargs` …）。
   *
   * @param tokens 已切分的命令段 token。
   * @returns 内层命令文本；不是已知启动器或无内层命令时为 undefined。
   */
  private static launcherInnerOf(tokens: readonly string[]): string | undefined {
    const head = tokens[0] === undefined ? '' : ShellInterpreter.normalizeProgram(tokens[0]);
    if (head === 'xargs') return ShellInterpreter.xargsInnerOf(tokens);
    const spec = ShellInterpreter.LAUNCHERS[head];
    if (spec === undefined) return undefined;
    let index = 1;
    while (index < tokens.length) {
      const token = tokens[index] as string;
      if (token === '--') {
        index += 1;
        break;
      }
      if (token.startsWith('-') && token !== '-') {
        const lower = token.toLowerCase();
        const equals = lower.indexOf('=');
        const flag = equals < 0 ? lower : lower.slice(0, equals);
        const takesNext = spec.valueFlags.some((candidate) => candidate === flag);
        index += takesNext && equals < 0 ? 2 : 1;
        continue;
      }
      if (/^[A-Za-z_][A-Za-z0-9_]*=\S*$/u.test(token)) {
        index += 1;
        continue;
      }
      break;
    }
    let skipped = 0;
    while (skipped < spec.operands && index < tokens.length) {
      if (spec.numericOperand === true && !/^\d+$/u.test(tokens[index] as string)) break;
      index += 1;
      skipped += 1;
    }
    const inner = tokens.slice(index).join(' ').trim();
    return inner === '' ? undefined : inner;
  }

  /**
   * `xargs` 的内层命令：选项可带独立值（`-n 1`）或紧贴值（`-I{}`）。
   *
   * @param tokens 已切分的命令段 token。
   * @returns 内层命令文本；没有显式命令时为 undefined。
   */
  private static xargsInnerOf(tokens: readonly string[]): string | undefined {
    let index = 1;
    while (index < tokens.length) {
      const token = tokens[index] as string;
      if (token === '--') {
        index += 1;
        break;
      }
      if (!token.startsWith('-') || token === '-') break;
      const lower = token.toLowerCase();
      const takesNext = token.length === 2 && ['-i', '-l', '-n', '-p', '-s', '-a', '-d', '-e'].includes(lower);
      index += takesNext ? 2 : 1;
    }
    const inner = tokens.slice(index).join(' ').trim();
    return inner === '' ? undefined : inner;
  }
}
