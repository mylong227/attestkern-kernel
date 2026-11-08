/**
 * TS 消费方契约（2026-11-08 巡检 §6.3）：内核仓从**自己的**承诺面出发，核对真实应用仓
 * 有没有偷偷长回一份内嵌副本、有没有用到未承诺的路径、钉定版本是否与内核一致。
 *
 * ## 为什么需要（现状的不对称）
 *
 * 内核与应用是两仓，各自的 CI 互不触发：应用仓的 `kernel:check` 只能拿**已安装的包**比对，
 * 内核仓的 `crossRepoCheck` 此前只核对 Rust 侧的 `dangerous-commands.json` 真源——
 * 「应用侧影子副本 / 未承诺导入 / 钉版落后」三类漂移在内核 CI 里完全不可见。
 *
 * ## 四条判据（全部读内核仓当前事实，不看应用的自我声明）
 *
 * 1. **钉定形态**：`package.json#dependencies['@omniharness/kernel']` 必须是
 *    `file:vendor/omniharness-kernel-<版本>.tgz`（单一真源 + 可复现）；
 * 2. **安装一致**：`node_modules/@omniharness/kernel` 的版本必须等于钉定版本（防「改了
 *    package.json 没重装」/「缓存里的旧副本」）；不存在 node_modules 时跳过该子项；
 * 3. **导入闭包**：应用 `src/**` 里 `@omniharness/kernel[/…]` 的每一条导入都必须命中内核
 *    `exports` 显式条目；且只允许出现在 `src/host/kernel/` 对接面（单点纪律）；
 * 4. **影子面**：`src/host/extensions/**` 声明的符号名不得与内核承诺名重合——
 *    承诺面解析**必须穿透 curated 子路径的再导出桶**（`./sandbox` / `./mcp` / `./maintenance`）；
 *    只扫 `.d.ts` 直接声明会让桶里承诺的能力整类漏检（2026-11-08 的 11 个名字即由此暴露）。
 *
 * ## 口径与应用的 `kernelShadowScan` 对齐
 *
 * 跨仓不能共享代码，解析算法在两边各有一份；两边都以「`exports` 条目 → `.d.ts` →
 * 直接声明 + `export { … } from` + `export *` 递归」为准，判据用同一套夹具形态。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

/** 内核包名（唯一依赖键）。 */
const KERNEL_PACKAGE = '@omniharness/kernel';

/** 钉定形态：`file:vendor/omniharness-kernel-<版本>.tgz`（版本捕获组）。 */
const KERNEL_DEPENDENCY = /^file:vendor\/omniharness-kernel-(.+)\.tgz$/u;

/** 扫描的源码后缀（与应用的 `kernel:check` 判据 3/7 同口径，避免盲区类型）。 */
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs'];

/** 声明式导出：`export [declare] [abstract] class|function|… Name`。 */
const DECLARATION_RE =
  /export\s+(?:declare\s+)?(?:abstract\s+)?(class|function|const|let|var|enum|namespace|interface|type)\s+([A-Za-z_$][\w$]*)/gu;

/** 再导出名单：`export [type] { A, B as C } from './x.ts'`。 */
const REEXPORT_RE = /export\s+(?:type\s+)?\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]/gu;

/** 星号再导出：`export * from './x.ts'`。 */
const STAR_REEXPORT_RE = /export\s+\*\s+from\s+['"]([^'"]+)['"]/gu;

/** 导入 spec 的三种写法：`from 'x'` / `import 'x'` / `import('x')`。 */
const IMPORT_RE = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/gu;

/** curated 子路径键：单段、无 `.js` 后缀（`./sandbox` / `./maintenance` …）。 */
const CURATED_KEY = /^\.\/[a-z0-9-]+$/u;

/**
 * 把再导出 spec 解析成声明文件候选（`.ts` / `.js` / 省略后缀三种写法都收）。
 * @param {string} fromFile 引用方 `.d.ts`。
 * @param {string} spec 再导出 spec。
 * @returns {string[]} 候选声明文件（绝对路径）。
 */
const declarationCandidates = (fromFile, spec) => {
  const resolved = resolve(dirname(fromFile), spec);
  const base = resolved.replace(/\.d\.ts$/u, '').replace(/\.(?:js|ts)$/u, '');
  return [`${base}.d.ts`, resolved];
};

/**
 * 把再导出名单拆成导出名（`B as C` 取 C；`type X` 去掉 `type `）。
 * @param {string} raw 花括号内文本。
 * @returns {string[]} 导出名列表。
 */
const reexportedNames = (raw) =>
  raw
    .split(',')
    .map((part) => part.trim().replace(/^type\s+/u, ''))
    .filter((part) => part !== '')
    .map((part) => part.split(/\s+as\s+/u).at(-1)?.trim() ?? '')
    .filter((name) => name !== '');

/**
 * 把 exports 键映射到内核包里的声明文件（深路径 `x.js` 与 curated `x` 两种键形）。
 * @param {string} kernelRoot 内核仓根。
 * @param {string} key exports 键。
 * @returns {string} 声明文件绝对路径（可能不存在，由调用方过滤）。
 */
const declarationFileOf = (kernelRoot, key) => {
  const relativeKey = key.replace(/^\.\//u, '');
  const declaration = relativeKey.endsWith('.js')
    ? `${relativeKey.slice(0, -'.js'.length)}.d.ts`
    : `${relativeKey}.d.ts`;
  return join(kernelRoot, 'dist', declaration);
};

/**
 * TS 消费方契约核对（纯静态类）。
 */
export class AppContractCheck {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('AppContractCheck 是纯静态类，禁止实例化');
  }

  /**
   * 核对应用仓是否仍在消费内核承诺面（而非内嵌副本）。
   *
   * @param {object} options 依赖注入点。
   * @param {string} options.kernelRoot 内核仓根（读 `package.json#exports` 与 `dist/**`）。
   * @param {string} options.appRoot 应用仓根。
   * @param {(path: string) => boolean} [options.exists] 存在性探测（测试注入）。
   * @param {(path: string) => string} [options.readText] 读取文本（测试注入）。
   * @returns {{status: string, problems: string[], notes: string[]}} 核对结果。
   */
  static evaluate(options) {
    const kernelRoot = resolve(options.kernelRoot);
    const appRoot = resolve(options.appRoot);
    const exists = options.exists ?? ((path) => existsSync(path));
    const readText = options.readText ?? ((path) => readFileSync(path, 'utf8'));
    const problems = [];
    const notes = [];

    const kernelPackage = AppContractCheck.readJson(join(kernelRoot, 'package.json'), readText);
    if (kernelPackage === undefined) {
      return {
        status: 'skip',
        problems: [],
        notes: [`SKIP —— 内核仓缺 package.json（${kernelRoot}），无法核对应用契约`],
      };
    }
    const appPackage = AppContractCheck.readJson(join(appRoot, 'package.json'), readText);
    if (appPackage === undefined) {
      return {
        status: 'fail',
        problems: [`应用仓缺 package.json：${appRoot}`],
        notes,
      };
    }

    const pinnedVersion = AppContractCheck.checkDependency(appPackage, problems);
    let promised = new Map();
    try {
      promised = AppContractCheck.collectPromisedNames(kernelRoot, exists, readText);
      // dist 缺失/过期时承诺面会扫成 0：此时「找不到名字」不等于「没有影子」，直接 fail-closed
      // 并给出可执行动作（`cross:check` 独立运行时最容易踩，verify 里 build 在前不会）。
      if (promised.size === 0 && Object.keys(kernelPackage.exports ?? {}).length > 1) {
        problems.push(`内核 dist 缺声明（承诺面解析为 0）：先 npm run build 再核对应用契约`);
      }
      AppContractCheck.checkInstalled(appRoot, pinnedVersion, exists, readText, problems);
      AppContractCheck.checkImports(appRoot, kernelPackage, exists, readText, problems);
      AppContractCheck.checkShadows(appRoot, promised, exists, readText, problems);
    } catch (error) {
      // 读盘异常（权限 / 半删状态）不能当成「一致」：fail-closed 并把原因写进问题清单。
      problems.push(`应用契约核对异常：${error instanceof Error ? error.message : String(error)}`);
    }

    const kernelVersion = String(kernelPackage.version ?? 'unknown');
    notes.push(`应用仓：${appRoot}`);
    notes.push(
      `钉定：${pinnedVersion === undefined ? '缺失' : pinnedVersion} / 内核：${kernelVersion} / ` +
        `承诺导出名 ${String(promised.size)} 个`,
    );
    if (pinnedVersion !== undefined && pinnedVersion !== kernelVersion) {
      // 信息项而非失败：应用只能消费**已发布**的 tag，内核工作树领先是发布前的常态；
      // 发布后跑 `kernel:vendor` 即可对齐（v0.1.0-alpha.N 的约束见 CHANGELOG）。
      notes.push(`注：应用钉 ${pinnedVersion}，内核工作树 ${kernelVersion}——发版后需重新 vendor`);
    }
    return { status: problems.length === 0 ? 'ok' : 'fail', problems, notes };
  }

  /**
   * 判据 1：依赖必须是 vendored tarball；返回钉定版本。
   *
   * @param {Record<string, unknown>} appPackage 应用 package.json。
   * @param {string[]} problems 问题收集器（原地追加）。
   * @returns {string | undefined} 钉定版本；形态非法时 undefined。
   */
  static checkDependency(appPackage, problems) {
    const dependency = appPackage.dependencies?.[KERNEL_PACKAGE];
    if (typeof dependency !== 'string') {
      problems.push(`package.json 未声明 ${KERNEL_PACKAGE}（应用没有消费内核）`);
      return undefined;
    }
    const match = KERNEL_DEPENDENCY.exec(dependency);
    if (match === null) {
      problems.push(
        `${KERNEL_PACKAGE} 必须是 file:vendor/omniharness-kernel-<版本>.tgz（当前 ${dependency}）`,
      );
      return undefined;
    }
    return match[1];
  }

  /**
   * 判据 2：已安装版本必须等于钉定版本（缺 node_modules 时跳过）。
   *
   * @param {string} appRoot 应用仓根。
   * @param {string | undefined} pinnedVersion 钉定版本。
   * @param {(path: string) => boolean} exists 存在性探测。
   * @param {(path: string) => string} readText 读取文本。
   * @param {string[]} problems 问题收集器。
   * @returns {void}
   */
  static checkInstalled(appRoot, pinnedVersion, exists, readText, problems) {
    const installedPath = join(appRoot, 'node_modules', KERNEL_PACKAGE, 'package.json');
    if (pinnedVersion === undefined || !exists(installedPath)) return;
    const installed = AppContractCheck.readJson(installedPath, readText);
    const installedVersion = installed === undefined ? undefined : String(installed.version ?? '');
    if (installedVersion !== pinnedVersion) {
      problems.push(
        `已安装内核版本（${installedVersion ?? '未知'}）≠ 钉定版本（${pinnedVersion}）：` +
          '重装/重新 vendor 后再核对',
      );
    }
  }

  /**
   * 判据 3：导入 ⊆ 内核承诺清单，且只出现在 `src/host/kernel/` 对接面。
   *
   * @param {string} appRoot 应用仓根。
   * @param {Record<string, unknown>} kernelPackage 内核 package.json。
   * @param {(path: string) => boolean} exists 存在性探测。
   * @param {(path: string) => string} readText 读取文本。
   * @param {string[]} problems 问题收集器。
   * @returns {void}
   */
  static checkImports(appRoot, kernelPackage, exists, readText, problems) {
    const exportsMap = kernelPackage.exports ?? {};
    const promised = new Set(Object.keys(exportsMap));
    const surfaceDir = join(appRoot, 'src', 'host', 'kernel');
    const unlisted = new Set();
    const offSurface = new Set();
    for (const file of AppContractCheck.listSources(join(appRoot, 'src'), exists)) {
      const text = readText(file);
      for (const match of text.matchAll(IMPORT_RE)) {
        const spec = match[1];
        if (spec !== KERNEL_PACKAGE && !spec.startsWith(`${KERNEL_PACKAGE}/`)) continue;
        const key = spec === KERNEL_PACKAGE ? '.' : `./${spec.slice(KERNEL_PACKAGE.length + 1)}`;
        if (!promised.has(key)) unlisted.add(`${relative(appRoot, file)} -> ${spec}`);
        if (!file.startsWith(surfaceDir + sep) && file !== surfaceDir) {
          offSurface.add(relative(appRoot, file));
        }
      }
    }
    if (unlisted.size > 0) {
      problems.push(
        `应用导入了内核未承诺的路径（${String(unlisted.size)} 条，install 期会 404）：\n    ` +
          [...unlisted].slice(0, 10).join('\n    '),
      );
    }
    if (offSurface.size > 0) {
      problems.push(
        `应用绕过对接面直接导入内核包（只允许 src/host/kernel/，${String(offSurface.size)} 个文件）：\n    ` +
          [...offSurface].slice(0, 10).join('\n    '),
      );
    }
  }

  /**
   * 判据 4：extensions 声明的符号名 ∩ 内核承诺名 = ∅（影子副本回归即红）。
   *
   * @param {string} appRoot 应用仓根。
   * @param {Map<string, string[]>} promised 承诺名 → 承诺模块。
   * @param {(path: string) => boolean} exists 存在性探测。
   * @param {(path: string) => string} readText 读取文本。
   * @param {string[]} problems 问题收集器。
   * @returns {void}
   */
  static checkShadows(appRoot, promised, exists, readText, problems) {
    const declared = new Map();
    for (const file of AppContractCheck.listSources(join(appRoot, 'src', 'host', 'extensions'), exists)) {
      const text = readText(file);
      for (const match of text.matchAll(DECLARATION_RE)) {
        const name = match[2];
        if (!declared.has(name)) declared.set(name, []);
        declared.get(name).push(`${relative(appRoot, file).replaceAll('\\', '/')}#${match[1]}`);
      }
    }
    const shadows = [...declared.keys()].filter((name) => promised.has(name)).sort();
    if (shadows.length > 0) {
      const detail = shadows
        .map((name) => `${name}（${declared.get(name).join(', ')}）← 内核承诺于 ${promised.get(name).join(', ')}`)
        .join('\n    ');
      problems.push(
        `应用 extensions 里出现内核已承诺能力的同名实现（${String(shadows.length)} 个）：\n    ${detail}`,
      );
    }
  }

  /**
   * 递归收集内核承诺面：`exports` 条目 → `.d.ts` 的可达导出名。
   *
   * @param {string} kernelRoot 内核仓根。
   * @param {(path: string) => boolean} exists 存在性探测。
   * @param {(path: string) => string} readText 读取文本。
   * @returns {Map<string, string[]>} 导出名 → 承诺模块（相对内核 dist）。
   */
  static collectPromisedNames(kernelRoot, exists, readText) {
    const names = new Map();
    const pkg = AppContractCheck.readJson(join(kernelRoot, 'package.json'), readText);
    const exportsMap = pkg?.exports ?? {};
    for (const key of Object.keys(exportsMap)) {
      // 根入口 `.` 是整包索引桶：同名符号在深路径/curated 条目上一样会被扫到，跳过防噪声。
      if (key === '.') continue;
      const dts = declarationFileOf(kernelRoot, key);
      if (!exists(dts)) continue;
      const module = relative(kernelRoot, dts).replaceAll('\\', '/');
      AppContractCheck.collectModule(dts, module, names, new Set(), exists, readText);
    }
    return names;
  }

  /**
   * 递归收集单个声明模块的导出名（直接声明 + 再导出名单 + 星号再导出）。
   *
   * @param {string} dtsPath 声明文件绝对路径。
   * @param {string} module 承诺模块（归因）。
   * @param {Map<string, string[]>} names 收集器。
   * @param {Set<string>} visited 已访问文件（防循环）。
   * @param {(path: string) => boolean} exists 存在性探测。
   * @param {(path: string) => string} readText 读取文本。
   * @returns {void}
   */
  static collectModule(dtsPath, module, names, visited, exists, readText) {
    if (visited.has(dtsPath) || !exists(dtsPath)) return;
    visited.add(dtsPath);
    const add = (name) => {
      if (!names.has(name)) names.set(name, []);
      if (!names.get(name).includes(module)) names.get(name).push(module);
    };
    const text = readText(dtsPath);
    for (const match of text.matchAll(DECLARATION_RE)) add(match[2]);
    for (const match of text.matchAll(REEXPORT_RE)) {
      for (const name of reexportedNames(match[1])) add(name);
    }
    for (const match of text.matchAll(STAR_REEXPORT_RE)) {
      for (const candidate of declarationCandidates(dtsPath, match[1])) {
        AppContractCheck.collectModule(candidate, module, names, visited, exists, readText);
      }
    }
  }

  /**
   * 递归列出源码文件（跳过 `.d.ts`）。
   *
   * @param {string} dir 起始目录。
   * @param {(path: string) => boolean} exists 存在性探测。
   * @returns {string[]} 绝对路径（目录不存在时为空）。
   */
  static listSources(dir, exists) {
    if (!exists(dir)) return [];
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        out.push(...AppContractCheck.listSources(path, exists));
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name.endsWith('.d.ts')) continue;
      if (!SOURCE_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) continue;
      out.push(path);
    }
    return out;
  }

  /**
   * 读 JSON 文件（缺失或非法 JSON 返回 undefined）。
   *
   * @param {string} path 文件路径。
   * @param {(path: string) => string} readText 读取文本。
   * @returns {any} 解析结果。
   */
  static readJson(path, readText) {
    try {
      return JSON.parse(readText(path));
    } catch {
      return undefined;
    }
  }
}
