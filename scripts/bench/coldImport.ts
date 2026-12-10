#!/usr/bin/env node
/**
 * 冷 import 探针（B1，2026-12-10）：把「嵌入方装好包后首次 `import('@omniharness/kernel')` 要等多久」
 * 从叙事变成可复现数字——`npm run bench:cold` 跑 5 次取中位数，`--check <budgetMs>` 超基线即红。
 *
 * 归因结论（2026-12-10 实测，Win32 NVMe）：
 * - dist/index.js 冷 import ≈ 1.63s；src/index.ts（--experimental-transform-types）≈ 2.5s；
 * - 主因是 **2369 个文件的静态模块图** + Windows fs 延迟（profile 里 internalModuleStat/lstat
 *   占绝对主导；外部包 stub 掉后几乎不变 ⇒ 不是依赖重，是图大）；node:module compile cache
 *   在此形态下无收益（TS 源走 transform，不在 V8 缓存路径上）；
 * - 内存：RSS +71MB / heapUsed +48MB。
 * - 改进路径（需拆 API 面，另行立项）：组合根（Runtime/ConfigFactory/Agent）保持 eager，
 *   OmniKernel/receipts/MCP-serve 等「宿主只偶尔用」的面 lazy 化，预估可省 ~600ms。
 *
 * 运行：`npm run bench:cold`（需先 npm run build）。
 * 门禁：`node scripts/bench/coldImport.ts --check 2000`（CI 可用；阈值放 CI 环境配置里）。
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

export class ColdImportProbe {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /** 子进程探针源码：只做一次 import 并上报毫秒（独立进程保证「冷」）。 */
  private static readonly CHILD_SOURCE = [
    'const start = performance.now();',
    'await import(process.argv[1]);',
    'process.stdout.write(String(performance.now() - start));',
  ].join('\n');

  /** 跑一次冷 import（独立子进程，FS 已暖但模块图全新）。 */
  private static runOnce(targetUrl: string): number {
    const result = spawnSync(
      process.execPath,
      ['--input-type=module', '--eval', ColdImportProbe.CHILD_SOURCE, targetUrl],
      { encoding: 'utf8', windowsHide: true, timeout: 120000, cwd: dirname(fileURLToPath(targetUrl)) },
    );
    if (result.status !== 0) {
      throw new Error(
        `冷 import 子进程失败（exit ${String(result.status)}）：` +
          `${String(result.stderr ?? result.error?.message ?? '').slice(0, 400)}`,
      );
    }
    const ms = Number(String(result.stdout).trim());
    if (!Number.isFinite(ms) || ms <= 0) {
      throw new Error(`冷 import 子进程输出不可读：${String(result.stdout).slice(0, 100)}`);
    }
    return ms;
  }

  /**
   * 测量 dist/index.js 冷 import：RUNS 次（首次丢弃——子进程模板自身首跑有 JIT 预热），
   * 取中位数并附带 min/max。
   * @param root 仓库根。
   * @param runs 测量次数（含预热；实际样本 = runs - 1）。
   * @returns 中位数毫秒与样本。
   */
  public static measure(root: string, runs = 6): { medianMs: number; samples: readonly number[] } {
    const dist = join(resolve(root), 'dist', 'index.js');
    if (!existsSync(dist)) {
      throw new Error('dist/index.js 不存在：先 npm run build（测的是发布物而非源码）');
    }
    const targetUrl = `file:///${dist.split('\\').join('/')}`;
    const all: number[] = [];
    for (let i = 0; i < runs; i++) {
      all.push(ColdImportProbe.runOnce(targetUrl));
    }
    const samples = all.slice(1); // 丢首跑（loader 模板预热）
    const sorted = [...samples].sort((a, b) => a - b);
    return { medianMs: sorted[Math.floor(sorted.length / 2)], samples };
  }

  /** CLI：`--check <budgetMs>` 时超基线即 exit 1。 */
  public static run(argv: readonly string[]): number {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
    const checkIndex = argv.indexOf('--check');
    const budget = checkIndex >= 0 ? Number(argv[checkIndex + 1]) : undefined;
    try {
      const { medianMs, samples } = ColdImportProbe.measure(root);
      console.log(
        `[bench:cold] dist/index.js 冷 import 中位数 ${String(Math.round(medianMs))}ms` +
          `（样本 ${samples.map((s) => String(Math.round(s))).join('/')}ms；归因见脚本头注）`,
      );
      if (budget !== undefined) {
        if (medianMs > budget) {
          console.error(`[bench:cold] 失败 —— ${String(Math.round(medianMs))}ms 超基线 ${String(budget)}ms`);
          return 1;
        }
        console.log(`[bench:cold] OK —— ≤ 基线 ${String(budget)}ms`);
      }
      return 0;
    } catch (error) {
      console.error(`[bench:cold] 失败 —— ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  }

  /** 是否由 node 直接执行。 */
  public static isMain(): boolean {
    if (process.argv[1] === undefined) return false;
    return resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  }
}

if (ColdImportProbe.isMain()) {
  process.exit(ColdImportProbe.run(process.argv.slice(2)));
}
