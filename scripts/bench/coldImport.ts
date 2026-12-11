#!/usr/bin/env node
/** 冷 import 探针：独立子进程测 dist/index.js 首次 import 的中位耗时；`--check <ms>` 超预算即红。 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export class ColdImportProbe {
  /** 含首跑的测量次数；首跑丢弃后取余下样本中位数。 */
  private static readonly RUNS = 6;

  private constructor() {}

  /** 子进程只做一次 import 并回报毫秒。 */
  private static readonly CHILD_SOURCE = [
    'const start = performance.now();',
    'await import(process.argv[1]);',
    'process.stdout.write(String(performance.now() - start));',
  ].join('\n');

  /**
   * 跑一次冷 import（独立子进程）。
   * @param targetUrl 目标模块的 file:// URL。
   * @returns 耗时毫秒。
   */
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
   * 测 dist/index.js 冷 import。
   * @param root 仓库根。
   * @param runs 测量次数（含首跑；至少 3 次）。
   * @returns 中位数与参与统计的样本（不含首跑）。
   */
  public static measure(root: string, runs = ColdImportProbe.RUNS): { medianMs: number; samples: readonly number[] } {
    if (!Number.isInteger(runs) || runs < 3) {
      throw new Error(`runs=${String(runs)} 无意义：至少要 3 次`);
    }
    const dist = join(resolve(root), 'dist', 'index.js');
    if (!existsSync(dist)) {
      throw new Error('dist/index.js 不存在：先 npm run build');
    }
    const targetUrl = `file:///${dist.split('\\').join('/')}`;
    const all: number[] = [];
    for (let index = 0; index < runs; index += 1) {
      all.push(ColdImportProbe.runOnce(targetUrl));
    }
    const samples = all.slice(1);
    const sorted = [...samples].sort((left, right) => left - right);
    return { medianMs: sorted[Math.floor(sorted.length / 2)], samples };
  }

  /**
   * 解析 `--check` 预算（缺值/非正数即抛错，门禁参数写错必须红）。
   * @param argv 参数。
   * @returns 预算毫秒；未提供 `--check` 时为 undefined。
   */
  private static budgetOf(argv: readonly string[]): number | undefined {
    const index = argv.indexOf('--check');
    if (index < 0) return undefined;
    const raw = argv[index + 1];
    const budget = Number(raw);
    if (raw === undefined || raw.trim() === '' || !Number.isFinite(budget) || budget <= 0) {
      throw new Error(`--check 需要一个正数毫秒预算（收到 ${String(raw)}）`);
    }
    return budget;
  }

  /**
   * CLI 入口。
   * @param argv 参数（不含 node 与脚本路径）。
   * @returns 退出码（0 通过 / 1 失败）。
   */
  public static run(argv: readonly string[]): number {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
    try {
      const budget = ColdImportProbe.budgetOf(argv);
      const { medianMs, samples } = ColdImportProbe.measure(root);
      console.log(
        `[bench:cold] dist/index.js 冷 import 中位数 ${String(Math.round(medianMs))}ms` +
          `（样本 ${samples.map((sample) => String(Math.round(sample))).join('/')}ms）`,
      );
      if (budget !== undefined) {
        if (medianMs > budget) {
          console.error(`[bench:cold] 失败 —— ${String(Math.round(medianMs))}ms 超预算 ${String(budget)}ms`);
          return 1;
        }
        console.log(`[bench:cold] OK —— ≤ 预算 ${String(budget)}ms`);
      }
      return 0;
    } catch (error) {
      console.error(`[bench:cold] 失败 —— ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  }

  /**
   * 是否由 node 直接执行。
   * @returns 直接执行时为 true。
   */
  public static isMain(): boolean {
    if (process.argv[1] === undefined) return false;
    return resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  }
}

if (ColdImportProbe.isMain()) {
  process.exit(ColdImportProbe.run(process.argv.slice(2)));
}
