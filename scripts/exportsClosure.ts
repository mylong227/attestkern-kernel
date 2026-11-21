#!/usr/bin/env node
/**
 * 迁移桥显式化（M21 Phase 2，设计底稿 RESEARCH-2026-11C 已归档）：
 * 把 `package.json#exports` 的 `"./*"` 通配桥替换为**应用实际消费的显式闭包清单**。
 *
 * ## 为什么在内核仓
 *
 * 承诺面（exports）是内核的；消费闭包是应用派生的。脚本放在内核侧、以 `OMNI_APP_ROOT`
 * 指向应用仓（与 app 侧 vendorKernel.mjs 的 `OMNI_KERNEL_ROOT` 对称）——生成产物
 * （显式清单）提交进内核，应用侧 `kernel:check` 再反向校验「实际导入 ⊆ 清单」，
 * 两仓各自机检、漂移在 install/CI 期就红。
 *
 * ## 用法
 *
 *   node scripts/exportsClosure.ts                      # 只校验：通配/条目/缺失报告（退出码 1 = 有通配或缺失）
 *   OMNI_APP_ROOT=D:\path\to\app node scripts/exportsClosure.ts
 *                                                        # 校验 + 按应用消费闭包重写 exports（删通配、加显式条目）
 *
 * ## 规则
 *
 * - 应用侧扫描 `<app>` 下全部 ts/tsx 源文件内的 `@omniharness/kernel/<spec>` 静态导入；
 * - spec 必须以 `.js` 结尾（目录式导入 fail-closed，不猜测）；
 * - curated 子路径（embed/tools/receipts/…）与 `./package.json` 原样保留；
 * - 重写 = 删两条通配 + 逐条显式（`./<spec>` → `./dist/<spec>`），JSON 全量回写
 *   （键序保持、2 空格缩进，与手写格式一致；无变化不落盘）。
 *
 * 2026-11-08 审计 P1：`exportsClosure.verify` 原本只服务本 CLI，构建路径完全没校验
 * 「exports 的每个显式目标在 dist 里存在」——发布包可能带空承诺。现该检查作为
 * `ExportsClosure.verify(root, exportsMap)` 对外暴露，`scripts/build.ts` 直接复用
 * （第三份手写 = 收敛信号；不复制实现）。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SourceGraph } from './lib/sourceGraph.ts';

export class ExportsClosure {
  /** curated 子路径（package.json#exports 里本就显式存在的键，重写时原样保留）。 */
  static CURATED_KEYS = new Set([
    '.',
    './package.json',
    './embed',
    './tools',
    './receipts',
    './sandbox',
    './governance',
    './mcp',
    './workbench',
    './workbench-view',
  ]);

  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('ExportsClosure 是纯静态类，禁止实例化');
  }

  /**
   * 校验 exports 映射：通配存在性 + 显式条目的 dist 文件存在性。
   *
   * @param {string} root 包根（含 dist/）。
   * @param {Record<string, unknown>} exportsMap package.json#exports。
   * @returns {{wildcards: string[], explicit: number, missing: number,
   *   missingTargets: {key: string, target: string}[]}} 校验结果。
   */
  static verify(root, exportsMap) {
    const keys = Object.keys(exportsMap ?? {});
    const wildcards = keys.filter((key) => key.includes('*'));
    const missingTargets = [];
    let explicit = 0;
    for (const [key, value] of Object.entries((exportsMap ?? {}) as Record<string, string | { default?: string }>)) {
      if (key.includes('*')) continue;
      const target = typeof value === 'string' ? value : value?.default;
      if (typeof target !== 'string' || !target.startsWith('./dist/')) continue;
      explicit += 1;
      if (!existsSync(join(root, target.slice(2)))) {
        missingTargets.push({ key, target });
      }
    }
    return { wildcards, explicit, missing: missingTargets.length, missingTargets };
  }

  /**
   * 从应用源码提取全部 `@omniharness/kernel/<spec>` 静态导入 spec（去重、排序）。
   *
   * @param {string} appRoot 应用仓根。
   * @returns {string[]} 排序后的 spec 列表。
   */
  static extractAppSpecs(appRoot: string): string[] {
    const specs = new Set<string>();
    const pattern = /(?:from|import)\s*[\s(]*['"]@omniharness\/kernel\/([^'"]+)['"]/gu;
    const files = SourceGraph.walkSources(appRoot, {
      extensions: ['.ts', '.tsx'],
      skipDeclarationFiles: false,
      sorted: true,
      skipDotDirectories: true,
      skipDirectories: ['node_modules', 'dist'],
    });
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(pattern)) {
        specs.add(match[1]);
      }
    }
    return [...specs].sort();
  }

  /**
   * CLI 入口（`OMNI_APP_ROOT` 由环境变量提供，无命令行参数）。
   *
   * @returns {number} 退出码（0 绿 / 1 校验失败 / 2 应用根或 spec 非法）。
   */
  static run() {
    const root = resolve(process.cwd());
    const pkgPath = join(root, 'package.json');
    const appRootEnvironment = process.env.OMNI_APP_ROOT;
    const appRoot = appRootEnvironment === undefined ? undefined : resolve(appRootEnvironment);
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    const before = ExportsClosure.verify(root, pkg.exports);
    for (const miss of before.missingTargets) {
      console.error(`  缺失 dist 产物：${miss.key} -> ${miss.target}`);
    }
    console.log(
      `[exports] 现状：通配 ${String(before.wildcards.length)} 条（${before.wildcards.join(', ')}），` +
        `显式 dist 条目 ${String(before.explicit)}，缺失 ${String(before.missing)}`,
    );

    if (appRoot === undefined) {
      const ok = before.wildcards.length === 0 && before.missing === 0;
      console.log(ok ? '[exports] 校验通过（显式闭包）' : '[exports] 校验失败（存在通配或缺失条目）');
      return ok ? 0 : 1;
    }

    if (!existsSync(join(appRoot, 'package.json'))) {
      console.error(`[exports] OMNI_APP_ROOT 不是包根：${appRoot}`);
      return 2;
    }

    // 提取消费闭包（fail-closed：非 .js 结尾 / 含通配或上跳的 spec 一律拒绝，不做目录式猜测）。
    const specs = ExportsClosure.extractAppSpecs(appRoot);
    const bad = specs.filter((spec) => !spec.endsWith('.js') || spec.includes('*') || spec.includes('..'));
    if (bad.length > 0) {
      console.error(`[exports] 非 .js / 非法 spec（拒绝生成，请先修正应用侧导入）：\n  ${bad.join('\n  ')}`);
      return 2;
    }

    // 组装新 exports：curated 原样保留（键序不动），deep 条目按 spec 排序追加，通配删除。
    const curated = {};
    for (const [key, value] of Object.entries(pkg.exports)) {
      if (ExportsClosure.CURATED_KEYS.has(key) && !key.includes('*')) curated[key] = value;
    }
    const deep = {};
    for (const spec of specs) {
      const key = `./${spec}`;
      if (Object.prototype.hasOwnProperty.call(curated, key)) continue;
      deep[key] = `./dist/${spec}`;
    }
    pkg.exports = { ...curated, ...deep };
    const after = ExportsClosure.verify(root, pkg.exports);
    for (const miss of after.missingTargets) {
      console.error(`  缺失 dist 产物：${miss.key} -> ${miss.target}`);
    }

    const serialized = `${JSON.stringify(pkg, null, 2)}\n`;
    const original = readFileSync(pkgPath, 'utf8');
    if (serialized === original) {
      console.log(`[exports] 无变化（显式闭包 ${String(Object.keys(deep).length)} 条已就位）`);
      return after.wildcards.length > 0 || after.missing > 0 ? 1 : 0;
    }
    writeFileSync(pkgPath, serialized, 'utf8');
    console.log(
      `[exports] 已重写：删除通配 ${String(before.wildcards.length)} 条，` +
        `显式 deep 条目 ${String(Object.keys(deep).length)} 条（来源：${appRoot}），` +
        `curated ${String(Object.keys(curated).length)} 条保留；` +
        `缺失 dist 产物 ${String(after.missing)}`,
    );
    return after.wildcards.length > 0 || after.missing > 0 ? 1 : 0;
  }

  /**
   * 判断本模块是否被 `node scripts/exportsClosure.ts` 直接执行。
   *
   * @returns {boolean} 直接执行返回 true；被 import 返回 false。
   */
  static isMain() {
    if (process.argv[1] === undefined) return false;
    return resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  }
}

if (ExportsClosure.isMain()) {
  process.exit(ExportsClosure.run());
}
