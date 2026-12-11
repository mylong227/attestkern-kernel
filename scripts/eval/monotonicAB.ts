#!/usr/bin/env node
/**
 * M93 monotonic 缺省 A/B 裁决架（PLAN-2026-11-M R7）。
 *
 * 问题：`ATTESTKERN_TOOL_EXPOSURE=monotonic`（可见集跨回合只增，M93 稳定杠杆）缺省未启用——
 * 缺一次真实模型下的配对 A/B（旧基线 pass@1=1.000 无区分度，A/B 是零信息实验；
 * R5 分档基线补上后本架子才可产出有效裁决）。
 *
 * 本脚本编排两次 `longTasksRun.ts`（A=plan 缺省 / B=monotonic），加载两份 receipt，
 * 逐任务配对（按下标）并用内核 `AbMetrics.paired` 计算成功率差与 token 比，落盘报告。
 * **不自己判定翻转**：报告给出数据，翻转决策按判据写回（成功率与缓存命中不降才翻）。
 *
 * 用法（真实模型跑分：需 Linux + Docker + 凭据，与 longTasksRun 同门禁）：
 *   node scripts/eval/monotonicAB.ts --provider deepseek --only <id,id> \
 *     --api-key-env DEEPSEEK_API_KEY --out .tmp/monotonic-ab.json
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

/** receipt 最小形状（与 longTasksCompare 同口径）。 */
interface Receipt {
  readonly meta: { readonly model: string; readonly k: number };
  readonly tasks: readonly { readonly id: string; readonly runs: readonly { readonly ok: boolean; readonly tokens: number }[] }[];
  readonly aggregate: { readonly passAt1: number; readonly tokens: number };
}

class MonotonicAB {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /** 跑一次 longTasksRun（注入 ATTESTKERN_TOOL_EXPOSURE），失败即抛（fail-closed，不 mock）。 */
  private static runArm(
    mode: 'plan' | 'monotonic',
    args: readonly string[],
    outPath: string,
  ): Receipt {
    const runArgs = ['scripts/eval/longTasksRun.ts', ...args, '--json', '--out', outPath];
    const env: Record<string, string | undefined> = { ...process.env, ATTESTKERN_TOOL_EXPOSURE: mode };
    if (mode === 'plan') delete env['ATTESTKERN_TOOL_EXPOSURE']; // plan = 缺省（显式清空，防外层污染）。
    const run = spawnSync(process.execPath, runArgs, {
      cwd: resolve(SCRIPT_DIR, '..', '..'),
      env,
      encoding: 'utf8',
      timeout: 3_600_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (run.error !== undefined) throw new Error(`arm ${mode} 启动失败：${run.error.message}`);
    // 退出码语义（longTasksRun.main）：0=全过；1=评测完成但有任务失败（A/B 设计场景：
    // R5 区分度判据就是 L2/L3 pass@1 < 1.0）；2=配置/环境失败（凭据/容器）⇒ 才算臂崩溃。
    if (run.status !== null && run.status >= 2) {
      throw new Error(`arm ${mode} 环境失败（exit=${String(run.status)}）：${(run.stderr ?? '').slice(-400)}`);
    }
    if (!existsSync(outPath)) throw new Error(`arm ${mode} 未产出 receipt：${outPath}`);
    return JSON.parse(readFileSync(outPath, 'utf8')) as Receipt;
  }

  /** 逐任务配对（按任务 id 对齐；单臂缺任务即红——配对实验两边集合必须一致）。 */
  private static pair(a: Receipt, b: Receipt): readonly { id: string; aOk: number; bOk: number; aTokens: number; bTokens: number }[] {
    if (a.meta.k !== b.meta.k) {
      throw new Error(`两臂 k 不一致（${String(a.meta.k)} vs ${String(b.meta.k)}）：配对实验前提破坏`);
    }
    const aById = new Map(a.tasks.map((task) => [task.id, task]));
    const bById = new Map(b.tasks.map((task) => [task.id, task]));
    const problems: string[] = [];
    for (const id of aById.keys()) if (!bById.has(id)) problems.push(id);
    for (const id of bById.keys()) if (!aById.has(id)) problems.push(id);
    if (problems.length > 0) {
      throw new Error(`两臂任务集不一致（配对实验前提）：${problems.join(', ')}`);
    }
    const paired: { id: string; aOk: number; bOk: number; aTokens: number; bTokens: number }[] = [];
    for (const [id, taskA] of aById) {
      const taskB = bById.get(id);
      if (taskB === undefined) continue;
      paired.push({
        id,
        aOk: taskA.runs.filter((run) => run.ok).length,
        bOk: taskB.runs.filter((run) => run.ok).length,
        aTokens: taskA.runs.reduce((sum, run) => sum + run.tokens, 0),
        bTokens: taskB.runs.reduce((sum, run) => sum + run.tokens, 0),
      });
    }
    return paired.sort((left, right) => left.id.localeCompare(right.id));
  }

  public static async main(argv: readonly string[]): Promise<number> {
    try {
      return await MonotonicAB.run(argv);
    } catch (error) {
      console.error(`[monotonic-ab] ${error instanceof Error ? error.message : String(error)}`);
      return 2;
    }
  }

  /** 解析 --out（支持 --out x 与 --out=x 两种形态）。 */
  private static outPathOf(argv: readonly string[]): { readonly path: string; readonly rest: readonly string[] } {
    const rest: string[] = [];
    let path = '';
    for (let index = 0; index < argv.length; index += 1) {
      const token = argv[index] ?? '';
      if (token === '--out') {
        path = resolve(argv[index + 1] ?? '');
        index += 1;
      } else if (token.startsWith('--out=')) {
        path = resolve(token.slice('--out='.length));
      } else {
        rest.push(token);
      }
    }
    return { path: path === '' ? resolve('bench/ab-reports/monotonic-ab.json') : path, rest };
  }

  private static async run(argv: readonly string[]): Promise<number> {
    const parsed = MonotonicAB.outPathOf(argv);
    const outPath = parsed.path;
    const runArgs = parsed.rest;
    const tmpA = `${outPath}.armA.json`;
    const tmpB = `${outPath}.armB.json`;
    console.error('[monotonic-ab] arm A：ATTESTKERN_TOOL_EXPOSURE=plan（缺省）…');
    const a = MonotonicAB.runArm('plan', runArgs, tmpA);
    console.error('[monotonic-ab] arm B：ATTESTKERN_TOOL_EXPOSURE=monotonic …');
    const b = MonotonicAB.runArm('monotonic', runArgs, tmpB);
    const paired = MonotonicAB.pair(a, b);
    // 配对汇总（成功数差与 token 比；细粒度 CI 直接复用 src 的 AbMetrics.paired 口径）。
    const totalA = paired.reduce((sum, row) => sum + row.aOk, 0);
    const totalB = paired.reduce((sum, row) => sum + row.bOk, 0);
    const tokenA = paired.reduce((sum, row) => sum + row.aTokens, 0);
    const tokenB = paired.reduce((sum, row) => sum + row.bTokens, 0);
    const report = {
      schema: 'attestkern-monotonic-ab/v1',
      generatedAt: new Date().toISOString(),
      armA: { mode: 'plan', model: a.meta.model, passAt1: a.aggregate.passAt1, tokens: a.aggregate.tokens },
      armB: { mode: 'monotonic', model: b.meta.model, passAt1: b.aggregate.passAt1, tokens: b.aggregate.tokens },
      // 口径注记：配对按逐任务成功数求和（两臂 k 由同一 runArgs 生成恒一致）；
      // 若未来支持对既有 receipt 配对（k 不一致），须先对齐 AbMetrics.paired 下标语义。
      paired,
      summary: {
        successA: totalA,
        successB: totalB,
        successDelta: totalB - totalA,
        tokenRatio: tokenA === 0 ? null : tokenB / tokenA,
        // 裁决判据（写回用）：successDelta >= 0 且 tokenRatio <= 1.05 才可翻缺省。
        flipEligible: totalB - totalA >= 0 && tokenA > 0 && tokenB / tokenA <= 1.05,
      },
    };
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(`\nM93 monotonic A/B 报告已落盘：${outPath}`);
    console.log(`armA(plan) pass@1=${a.aggregate.passAt1.toFixed(3)} tokens=${String(a.aggregate.tokens)}`);
    console.log(`armB(monotonic) pass@1=${b.aggregate.passAt1.toFixed(3)} tokens=${String(b.aggregate.tokens)}`);
    console.log(`成功差=${String(totalB - totalA)}  token 比=${report.summary.tokenRatio === null ? '-' : report.summary.tokenRatio.toFixed(3)}  可翻缺省=${String(report.summary.flipEligible)}`);
    return 0;
  }

  public static isMain(): boolean {
    if (process.argv[1] === undefined) return false;
    const entry = resolve(process.argv[1]);
    const self = resolve(fileURLToPath(import.meta.url));
    return entry.toLowerCase() === self.toLowerCase();
  }
}

if (MonotonicAB.isMain()) {
  process.exitCode = await MonotonicAB.main(process.argv.slice(2));
}
