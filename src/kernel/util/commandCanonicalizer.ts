import { ArrayAt } from './arrayAt.ts';
/**
 * 命令规范化。
 *
 * 目的：把「同一语义、不同包装」的命令映射到同一个 canonical token 序列，
 * 使审批缓存键不受 `bash -lc "x"` 与 `bash -c "x"` 这类包装差异影响。
 * 纯函数、无第三方依赖，不会执行命令，也不解析 shell 语法（无法安全拆分的脚本整体降级为标记 + 原文）。
 */

/** 降级标记：shell 脚本含多条命令/管道，无法归约为单条命令 token 序列。 */
export const SHELL_SCRIPT_MARKER = '__shell_script__';

/**
 * 无损词法片段的引用模式。
 *
 * 2026-11-08 审计 P0（审批缓存键碰撞）：`tokenizeShell` 丢掉引号定界符，导致
 * `echo 'a && rm -rf ~'` 与 `echo a && rm -rf ~` 归一到同一个 canonical 键。
 * 审批缓存键必须**区分**这两者，故这里按「原子 + 引用模式」保留原文结构。
 */
export type ShellAtomMode = 'literal' | 'single' | 'double' | 'escape' | 'operator';

/** 无损词法原子：同一引用模式下的一段原文。 */
export interface ShellAtom {
  /** 该段原文的来源（未引用 / 单引号内 / 双引号内 / 反斜杠转义 / 元字符操作符）。 */
  readonly mode: ShellAtomMode;
  /** 原文片段（转义原子只含被转义的那个字符；操作符原子含 `&&`/`||` 等原样符号）。 */
  readonly text: string;
}

/** 无损词法词元：一串原子（相邻原子来自不同引用模式时保持分段）。 */
export interface ShellWord {
  /** 该词元的原子序列（顺序即原文字面顺序）。 */
  readonly atoms: readonly ShellAtom[];
}

/** 降级标记：PowerShell 脚本（不做 PS 语法解析，整体保留）。 */
export const POWERSHELL_SCRIPT_MARKER = '__powershell_script__';

/** 降级标记：cmd 脚本（不做 cmd 语法解析，整体保留）。 */
export const CMD_SCRIPT_MARKER = '__cmd_script__';

/** 已知 POSIX shell 可执行名（比较前已取 basename 并去 .exe）。 */
const SHELLS: ReadonlySet<string> = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish']);

/** 会把后续内容视作脚本的 shell 开关。 */
const SHELL_SCRIPT_FLAGS: ReadonlySet<string> = new Set(['-c', '-lc', '-cl']);

/** 拆分归并符：出现任一即说明不是单条简单命令，不可安全去包装。 */
const COMPOUND_PATTERN = /&&|\|\||[|;&\n]/;

/**
 * 命令规范化器。
 *
 * 无状态、无 IO：同一实例可并发复用（默认实例见文件末尾组合根导出）。
 * `OOP 收口`（2026-09-11）：原静态方法族改为实例方法，消除 `static`。
 */
export class CommandCanonicalizer {
  /**
   * shell 词法切分：按空白分词，处理单/双引号与反斜杠转义。
   * 引号本身不保留，只保留其内容——保证「加不加引号」不改变 canonical 结果。
   */
  public tokenizeShell(input: string): string[] {
    const tokens: string[] = [];
    let current = '';
    let opened = false;
    let quote: '"' | "'" | undefined;
    for (let i = 0; i < input.length; i += 1) {
      const ch = ArrayAt.at(input, i);
      if (quote !== undefined) {
        if (ch === quote) {
          quote = undefined;
        } else {
          current += ch;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        opened = true;
        continue;
      }
      if (ch === '\\' && i + 1 < input.length) {
        current += ArrayAt.at(input, i + 1);
        i += 1;
        opened = true;
        continue;
      }
      if (this.isWhitespace(ch)) {
        if (opened || current !== '') {
          tokens.push(current);
          current = '';
          opened = false;
        }
        continue;
      }
      current += ch;
    }
    if (opened || current !== '') {
      tokens.push(current);
    }
    return tokens;
  }

  /**
   * 规范化命令：成功去包装时返回内层命令 token 序列；无法安全拆分时返回 `[标记, 原文]`。
   * 空输入返回空数组，调用方应视为「无可审批目标」。
   */
  public canonicalizeCommand(command: string): string[] {
    const raw = command.trim();
    if (raw === '') {
      return [];
    }
    const tokens = this.tokenizeShell(raw);
    const powershell = this.extractPowerShellScript(tokens);
    if (powershell !== undefined) {
      return [POWERSHELL_SCRIPT_MARKER, powershell];
    }
    const cmd = this.extractCmdScript(tokens);
    if (cmd !== undefined) {
      return [CMD_SCRIPT_MARKER, cmd];
    }
    const shell = this.extractShellScript(tokens);
    if (shell !== undefined) {
      const inner = shell.script.trim();
      // 仅内层为单条简单命令时才去包装；含管道/串联时保留脚本原文，避免误归并语义不同的命令。
      if (inner !== '' && !COMPOUND_PATTERN.test(inner)) {
        return this.tokenizeShell(inner);
      }
      return [SHELL_SCRIPT_MARKER, shell.shell, inner];
    }
    return tokens;
  }

  /** 规范化结果的稳定字符串表示（供审批缓存键使用）。 */
  public canonicalKeyOf(tokens: readonly string[]): string {
    return tokens.join(' ');
  }

  /**
   * **无损**缓存键：保留引号种类/位置、反斜杠转义与元字符结构。
   *
   * 2026-11-08 审计 P0：`canonicalizeCommand` 的 canonical 形态**故意**丢引号
   * （「加不加引号不改变 canonical」是给去包装/展示用的既有契约），因此**不能**直接
   * 拿来当审批缓存键——`echo 'a && rm -rf ~'` 与 `echo a && rm -rf ~` 会折叠成同一个键，
   * 一次对良性命令的审批即可放行任意复合命令。本方法只服务审批缓存：
   *
   *  - 同一语义、同一结构的命令 ⇒ 同一键（可缓存）；
   *  - 引号/转义/元字符/词边界任一不同 ⇒ 不同键（宁可 miss 多问一次，绝不误命中）；
   *  - 仍对 `bash -lc "x"` / `bash -c "x"` / 裸 `x` 做**严格**去包装（整条命令必须恰好是
   *    「shell + 若干开关 + 唯一脚本词元」，且脚本内部无复合结构），保留缓存命中率。
   *
   * @param command 原始命令文本（可含引号/转义/元字符）。
   * @returns 稳定且无损的缓存键字符串；空命令返回空串。
   */
  public cacheKeyOf(command: string): string {
    const raw = command.trim();
    if (raw === '') {
      return '';
    }
    const words = this.scanShell(raw);
    const inner = this.extractWrapperScript(words);
    if (inner !== undefined) {
      const script = inner.trim();
      if (script !== '' && !COMPOUND_PATTERN.test(script)) {
        return JSON.stringify(this.scanShell(script));
      }
    }
    return JSON.stringify(words);
  }

  /**
   * 无损词法扫描：把 shell 文本切成带引用模式的词元。
   *
   * 只做词法，不做语法分析；不会执行任何命令。引号/转义只记录结构，不去解释其语义。
   *
   * @param input 原始 shell 文本。
   * @returns 词元序列（空白折叠为词边界；元字符单独成词元）。
   */
  public scanShell(input: string): ShellWord[] {
    const words: ShellWord[] = [];
    let atoms: ShellAtom[] = [];
    const flushWord = (): void => {
      if (atoms.length > 0) {
        words.push({ atoms });
        atoms = [];
      }
    };
    for (let i = 0; i < input.length; i += 1) {
      const ch = ArrayAt.at(input, i);
      if (ch === "'") {
        const end = input.indexOf("'", i + 1);
        const stop = end === -1 ? input.length : end;
        atoms.push({ mode: 'single', text: input.slice(i + 1, stop) });
        i = stop;
        continue;
      }
      if (ch === '"') {
        let content = '';
        let j = i + 1;
        while (j < input.length && ArrayAt.at(input, j) !== '"') {
          const inner = ArrayAt.at(input, j);
          if (inner === '\\' && j + 1 < input.length) {
            content += inner + ArrayAt.at(input, j + 1);
            j += 2;
            continue;
          }
          content += inner;
          j += 1;
        }
        atoms.push({ mode: 'double', text: content });
        i = j;
        continue;
      }
      if (ch === '\\' && i + 1 < input.length) {
        atoms.push({ mode: 'escape', text: ArrayAt.at(input, i + 1) });
        i += 1;
        continue;
      }
      if (this.isWhitespace(ch)) {
        flushWord();
        continue;
      }
      if (this.isMetacharacter(ch)) {
        flushWord();
        const next = i + 1 < input.length ? ArrayAt.at(input, i + 1) : '';
        if ((ch === '&' || ch === '|') && next === ch) {
          words.push({ atoms: [{ mode: 'operator', text: ch + ch }] });
          i += 1;
          continue;
        }
        words.push({ atoms: [{ mode: 'operator', text: ch }] });
        continue;
      }
      const last = atoms.at(-1);
      if (last !== undefined && last.mode === 'literal') {
        atoms[atoms.length - 1] = { mode: 'literal', text: last.text + ch };
      } else {
        atoms.push({ mode: 'literal', text: ch });
      }
    }
    flushWord();
    return words;
  }

  /** 词元原文（各原子按字面顺序拼接；转义原子只含被转义的字符）。 */
  private plainTextOf(word: ShellWord): string {
    return word.atoms.map((atom) => atom.text).join('');
  }

  /**
   * 严格去包装：整条命令必须恰好是「POSIX shell + 若干开关 + 唯一脚本词元」。
   *
   * 与 `canonicalizeCommand` 共用同一判定（tokens 由无损词元映射而来）；因为要求
   * **全部**中间词元以 `-` 开头，`bash -c "rm -rf ~" ; ls` 这类「脚本后还有命令」的形态
   * 不再被误认成 `bash -c "ls"`。
   *
   * @param words 无损词元序列。
   * @returns 内层脚本原文；不是严格包装形态时 undefined。
   */
  private extractWrapperScript(words: readonly ShellWord[]): string | undefined {
    const tokens = words.map((word) => this.plainTextOf(word));
    const shell = this.extractShellScript(tokens);
    return shell === undefined ? undefined : shell.script;
  }

  /** 单字符是否为分词空白。 */
  private isWhitespace(ch: string): boolean {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
  }

  /** 是否为未引用时改变命令结构的元字符。 */
  private isMetacharacter(ch: string): boolean {
    return (
      ch === '|' ||
      ch === '&' ||
      ch === ';' ||
      ch === '(' ||
      ch === ')' ||
      ch === '<' ||
      ch === '>' ||
      ch === '`' ||
      ch === '\n'
    );
  }

  /** 取可执行名：去目录前缀、去 .exe 后缀、转小写（跨平台一致）。 */
  private basenameOf(program: string): string {
    const last = program.split(/[\\/]/).at(-1) ?? program;
    return last.toLowerCase().replace(/\.exe$/, '');
  }

  /** 提取 `bash -lc "script"` 形态（tokens 长度 ≥3，末尾为脚本）。 */
  private extractShellScript(
    tokens: readonly string[],
  ): { shell: string; script: string } | undefined {
    if (tokens.length < 3) {
      return undefined;
    }
    const shell = this.basenameOf(ArrayAt.at(tokens, 0));
    if (!SHELLS.has(shell)) {
      return undefined;
    }
    const flags = tokens.slice(1, -1);
    // 2026-11-08 审计 P0：要求**全部**中间词元都是开关（以 `-` 开头）。旧实现只要求
    // 「含有 -c」，于是 `bash -c "rm -rf ~" ; ls` 会把末尾的 `ls` 当脚本去包装，
    // 与直接审批 `ls` 归一到同一个键——同型碰撞的第二条路径。
    if (!flags.every((flag) => flag.startsWith('-'))) {
      return undefined;
    }
    if (!flags.some((flag) => SHELL_SCRIPT_FLAGS.has(flag))) {
      return undefined;
    }
    return { shell, script: ArrayAt.at(tokens, tokens.length - 1) };
  }

  /** 提取 `powershell -Command "script"` 形态（-EncodedCommand 无法规范化，按原文降级）。 */
  private extractPowerShellScript(tokens: readonly string[]): string | undefined {
    if (tokens.length < 2) {
      return undefined;
    }
    const program = this.basenameOf(ArrayAt.at(tokens, 0));
    if (program !== 'powershell' && program !== 'pwsh') {
      return undefined;
    }
    for (let i = 1; i < tokens.length; i += 1) {
      const flag = ArrayAt.at(tokens, i).toLowerCase();
      if (flag === '-encodedcommand') {
        return undefined;
      }
      if (flag === '-command' || flag === '-c') {
        const rest = tokens.slice(i + 1).join(' ');
        return rest === '' ? undefined : rest;
      }
    }
    return undefined;
  }

  /** 提取 `cmd /c "script"` 形态（`/c` 与 `/k` 之后整体为脚本，跳过 `/d` `/s` 等开关）。 */
  private extractCmdScript(tokens: readonly string[]): string | undefined {
    if (tokens.length < 2) {
      return undefined;
    }
    if (this.basenameOf(ArrayAt.at(tokens, 0)) !== 'cmd') {
      return undefined;
    }
    for (let i = 1; i < tokens.length; i += 1) {
      const flag = ArrayAt.at(tokens, i).toLowerCase();
      if (flag === '/c' || flag === '/k') {
        const rest = tokens.slice(i + 1).join(' ');
        return rest === '' ? undefined : rest;
      }
    }
    return undefined;
  }
}

// 2026-11-07 审计 P2：删除「静态门面 → 模块单例」的别名 shim（同一能力两套入口）。
/** 默认共享实例（无状态）。 */
export const commandCanonicalizer = new CommandCanonicalizer();
