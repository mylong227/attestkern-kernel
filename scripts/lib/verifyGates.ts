/**
 * `verify` 门禁命令解析器（AST 无关，纯文本命令解析；单一实现）。
 *
 * 旧口径只数 `npm run <script>`，把 `node scripts/x.ts` / `npx ...` / `npm exec ...`
 * 直连的门禁漏在计数之外。本类把一段 package script 拆成「门禁」：
 *  - `npm run <name>`：命名脚本（可递归展开）；
 *  - `node [flags] <file>`：直连脚本（`--experimental-transform-types` 等 flag 跳过，取首个文件参数）；
 *  - `npx ...` / `npm exec ...`：直连命令，各计 1 道。
 */

/** 一道门禁：命名脚本或直连命令。 */
interface Gate {
  readonly kind: 'script' | 'command';
  readonly name: string;
}

/** verify 链的门禁计数与递归叶子展开。 */
export class VerifyGates {
  /** 门禁命令分隔符（`&&` / `||` / `;` / 换行）。 */
  private static readonly SEPARATOR = /\s*(?:&&|\|\||;)\s*|\r?\n/u;

  /** Node 可执行文件参数里被当成脚本的形态（`x.ts` / `x.js` / `x.mjs` / `x.cjs`）。 */
  private static readonly NODE_FILE = /\.(?:[cm]?[jt]s)$/iu;

  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 统计一段脚本体内的门禁数（`verify.gates` 口径）。
   *
   * @param body package script 内容。
   * @returns 识别出的门禁数（不递归展开命名脚本）。
   */
  public static gateCountOf(body: string): number {
    return VerifyGates.gatesOf(body).length;
  }

  /**
   * 递归展开 `verify` 链，统计叶子检查数（`verify.checks` 口径）。
   *
   * 命名脚本继续展开；直连命令各算一个叶子；无法识别门禁的脚本整体算一个叶子
   * （例如 `tsc -p ...` / `vitest run`），与旧口径保持可比。
   *
   * @param scripts package.json 的 scripts 表。
   * @returns 叶子检查数量。
   */
  public static checksOf(scripts: Readonly<Record<string, string>>): number {
    const leaves = new Set<string>();
    const visit = (name: string, trail: ReadonlySet<string>): void => {
      if (trail.has(name)) return;
      const body = scripts[name];
      if (body === undefined) return;
      const gates = VerifyGates.gatesOf(body);
      if (gates.length === 0) {
        leaves.add(`script:${name}`);
        return;
      }
      const nextTrail = new Set(trail);
      nextTrail.add(name);
      for (const [index, gate] of gates.entries()) {
        if (gate.kind === 'script') {
          visit(gate.name, nextTrail);
          continue;
        }
        leaves.add(`command:${name}:${String(index)}:${gate.name}`);
      }
    };
    visit('verify', new Set());
    return leaves.size;
  }

  /**
   * 把脚本体解析成门禁列表。
   *
   * @param body package script 内容。
   * @returns 门禁列表（保持出现顺序）。
   */
  private static gatesOf(body: string): readonly Gate[] {
    const gates: Gate[] = [];
    for (const segment of body.split(VerifyGates.SEPARATOR)) {
      const gate = VerifyGates.gateOf(VerifyGates.tokensOf(segment));
      if (gate !== undefined) gates.push(gate);
    }
    return gates;
  }

  /**
   * 拆分一段命令的 token（去引号；package script 不含带空格的路径）。
   *
   * @param segment 单段命令。
   * @returns token 列表。
   */
  private static tokensOf(segment: string): readonly string[] {
    return segment
      .trim()
      .split(/\s+/u)
      .filter((token) => token !== '')
      .map((token) => token.replace(/^['"]|['"]$/gu, ''));
  }

  /**
   * 把 token 序列识别成一道门禁。
   *
   * @param tokens 单段命令的 token。
   * @returns 门禁；不是受支持形态时返回 undefined。
   */
  private static gateOf(tokens: readonly string[]): Gate | undefined {
    let index = 0;
    while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens[index] ?? '')) {
      index += 1;
    }
    const command = tokens[index];
    if (command === undefined) return undefined;
    if (command === 'npm') return VerifyGates.npmGateOf(tokens, index);
    if (command === 'npx') return { kind: 'command', name: 'npx' };
    if (command === 'node') return VerifyGates.nodeGateOf(tokens, index);
    return undefined;
  }

  /**
   * 识别 `npm run <name>` / `npm exec ...`。
   *
   * @param tokens 单段命令的 token。
   * @param index `npm` 所在下标。
   * @returns 门禁；不是 npm 门禁形态时返回 undefined。
   */
  private static npmGateOf(tokens: readonly string[], index: number): Gate | undefined {
    const subcommand = tokens[index + 1];
    if (subcommand === 'exec') return { kind: 'command', name: 'npm exec' };
    if (subcommand !== 'run') return undefined;
    const name = tokens.slice(index + 2).find((token) => !token.startsWith('-'));
    return name === undefined ? undefined : { kind: 'script', name };
  }

  /**
   * 识别 `node [flags] <file>`（flag 可带独立值，取首个带脚本后缀的参数）。
   *
   * @param tokens 单段命令的 token。
   * @param index `node` 所在下标。
   * @returns 门禁；没有脚本文件参数时返回 undefined。
   */
  private static nodeGateOf(tokens: readonly string[], index: number): Gate | undefined {
    const file = tokens
      .slice(index + 1)
      .find((token) => !token.startsWith('-') && VerifyGates.NODE_FILE.test(token));
    return file === undefined ? undefined : { kind: 'command', name: file };
  }
}
