/**
 * 源码图共享工具（单一实现）：目录遍历 / import specifier 提取 / specifier 解析。
 *
 * 抽出的动因（2026-11-08 审计 P2）：同一套「递归 `readdirSync` + 后缀过滤」在 6 个脚本里
 * 各抄一份，`import` 扫描器在 `reachability.ts` 与 `archCheck.ts` 各抄一份——任一处加固
 * （多引号 / 副作用导入 / 动态导入）都不会传导到其他门禁，等于六道门各自漏检。
 *
 * 口径（与原实现逐字节一致，迁移时用 baseline 报告对拍）：
 *  - `walkSources` 只负责**遍历**，默认 `readdirSync` 顺序（不排序），因为 `archCheck` 的
 *    Tarjan SCC 与报告顺序依赖遍历顺序；需要确定性的调用方显式传 `sorted: true`。
 *  - `importSpecifiers` 覆盖三种形态：`from 'x'`、副作用 `import 'x'`、字面量 `import('x')`；
 *    前两种由同一条行首锚定正则覆盖（`import 'x'` 无 `from` 分支）。
 *  - `resolveSpecifier` 的候选顺序固定：`.js → .ts`（NodeNext 写法）、`+.ts`、原样、`/index.ts`。
 *
 * 纯静态类：禁止实例化（`constructor` 直接抛错，JS 无 `private` 修饰符，以运行时守卫替代）。
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/**
 * 行首锚定的静态导入/再导出形态（含副作用 `import 'x'`、无空格 `import{x}from"y"`）。
 *
 * 2026-11-10 审计：旧式 `(?:import|export)\s+` 要求关键字后必须有空白，而
 * `import{execSync}from"node:fs"` / `import"node:fs"` 都是**合法** TS/JS ⇒ 依赖门禁漏检。
 * 现改为 `\b` + 可选 `from` 子句，specifier 前只要求引号。
 */
const STATIC_EDGE =
  /(?:^|\n)\s*(?:import|export)\b(?:[^'"]*?\bfrom\s*)?\s*['"]([^'"]+)['"]/g;

/** 字面量动态导入（单/双引号与反引号都收；允许 `import ('x')` 的空格形态）。 */
const DYNAMIC_EDGE = /\bimport\s*\(\s*(['"`])([^'"`]+)\1\s*\)/g;

/** walkSources 的可选遍历设置（缺省 = .ts 文件 / 跳过声明文件 / 不排序）。 */
export interface SourceWalkOptions {
  /** 收集的扩展名（缺省 [".ts"]）。 */
  extensions?: string[];
  /** 是否跳过 .d.ts。 */
  skipDeclarationFiles?: boolean;
  /** 是否按路径排序输出。 */
  sorted?: boolean;
  /** 是否跳过点目录（.git / .tmp 等）。 */
  skipDotDirectories?: boolean;
  /** 跳过的目录名集合。 */
  skipDirectories?: string[];
}

/** 归一后的遍历设置（`walkSources` 把可选参数折叠成必有字段后传给 `collect`）。 */
export interface SourceWalkSettings {
  /** 收集的扩展名。 */
  readonly extensions: readonly string[];
  /** 是否跳过 .d.ts。 */
  readonly skipDeclarationFiles: boolean;
  /** 是否按路径排序输出。 */
  readonly sorted: boolean;
  /** 是否跳过点目录。 */
  readonly skipDotDirectories: boolean;
  /** 跳过的目录名集合。 */
  readonly skipDirectories: ReadonlySet<string>;
}

export class SourceGraph {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('SourceGraph 是纯静态类，禁止实例化');
  }

  /**
   * 递归收集目录下的源码文件（绝对路径）。
   *
   * @param {string} root 起始目录（相对路径按当前工作目录解析）。
   * @param {object} [options] 过滤与顺序选项。
   * @param {readonly string[]} [options.extensions=['.ts']] 允许的后缀（大小写敏感）。
   * @param {boolean} [options.skipDeclarationFiles=true] 是否排除 `*.d.ts`。
   * @param {boolean} [options.sorted=false] 每层是否按文件名排序（默认保持文件系统顺序）。
   * @param {boolean} [options.skipDotDirectories=false] 是否跳过以 `.` 开头的目录。
   * @param {readonly string[]} [options.skipDirectories=[]] 需要整目录跳过的名字（如 node_modules/dist）。
   * @returns {string[]} 文件绝对路径（按遍历顺序）。
   */
  static walkSources(root: string, options: SourceWalkOptions = {}): string[] {
    const settings: SourceWalkSettings = {
      extensions: options.extensions ?? ['.ts'],
      skipDeclarationFiles: options.skipDeclarationFiles ?? true,
      sorted: options.sorted ?? false,
      skipDotDirectories: options.skipDotDirectories ?? false,
      skipDirectories: new Set(options.skipDirectories ?? []),
    };
    const out: string[] = [];
    SourceGraph.collect(resolve(root), settings, out);
    return out;
  }

  /**
   * 提取文本里的全部 import specifier（去重、保持首次出现顺序）。
   *
   * @param {string} text 源码文本（调用方自行决定是否先剥注释/类型导入）。
   * @returns {string[]} specifier 列表。
   */
  static importSpecifiers(text: string): string[] {
    const specs = new Set<string>();
    for (const match of text.matchAll(STATIC_EDGE)) {
      specs.add(match[1]);
    }
    for (const match of text.matchAll(DYNAMIC_EDGE)) {
      specs.add(match[2]);
    }
    return [...specs];
  }

  /**
   * 把相对 specifier 解析到已知文件（或磁盘上真实存在的文件）。
   *
   * @param {string} fromFile 引用方文件（绝对路径）。
   * @param {string} spec specifier（只对 `.` / `..` 开头的相对路径有意义）。
   * @param {ReadonlySet<string>} [knownFiles] 已知文件集合；省略时用 `existsSync` 探盘。
   * @returns {string|undefined} 命中的绝对路径；未命中返回 undefined。
   */
  static resolveSpecifier(fromFile: string, spec: string, knownFiles?: ReadonlySet<string>): string | undefined {
    const resolved = resolve(dirname(fromFile), spec);
    const candidates: string[] = [];
    if (resolved.endsWith('.js')) candidates.push(resolved.slice(0, -3) + '.ts');
    candidates.push(resolved + '.ts', resolved, join(resolved, 'index.ts'));
    if (knownFiles === undefined) {
      return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
    }
    return candidates.find((candidate) => knownFiles.has(candidate));
  }

  /**
   * 递归收集的内部步骤。
   *
   * @param dir 当前目录（绝对路径）。
   * @param settings 归一后的选项。
   * @param out 收集结果（原地追加）。
   * @returns 无。
   */
  static collect(dir: string, settings: SourceWalkSettings, out: string[]): void {
    const entries = readdirSync(dir, { withFileTypes: true });
    if (settings.sorted) entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (settings.skipDotDirectories && entry.name.startsWith('.')) continue;
        if (settings.skipDirectories.has(entry.name)) continue;
        SourceGraph.collect(path, settings, out);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!settings.extensions.some((extension) => entry.name.endsWith(extension))) continue;
      if (settings.skipDeclarationFiles && entry.name.endsWith('.d.ts')) continue;
      out.push(path);
    }
  }
}
