#!/usr/bin/env node
/**
 * 长任务多模型对照报告（PLAN-2026-11-M R6）。
 *
 * 把若干份 `longTasksRun.ts --json --out <path>` 的 receipt（schema attestkern-long-task-run/v1）
 * 按 model 分桶合并，产出逐模型 pass@1 / tokens / 缓存命中 / 失败拆解对照表。只做**已有实测的合并呈现**，
 * 绝不 mock 冒充跑分——receipt 缺失/形状不对即红（fail-closed）。
 *
 * 用法：
 *   node scripts/eval/longTasksCompare.ts --receipts <a.json,b.json,...> [--out <path>]
 *   # 或目录（该目录下全部 *.json）
 *   node scripts/eval/longTasksCompare.ts --receipts .tmp/receipts --out bench/longtask-model-baseline.json
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ModelUsage } from '../../src/contracts/ports/model/modelUsage.ts';
import { UsageCacheHit } from './lib/UsageCacheHit.ts';
import { PairedEvaluation } from './lib/pairedEvaluation.ts';

/** 最小 receipt 形状（attestkern-long-task-run/v1 的稳定字段）。 */
interface LongTaskReceipt {
  readonly schema: string;
  readonly meta: { readonly provider: string; readonly model: string; readonly tasks: number; readonly k: number };
  readonly aggregate: { readonly tasks: number; readonly runs: number; readonly successes: number; readonly passAt1: number; readonly tokens: number };
  readonly tasks?: readonly {
    readonly id: string;
    readonly runs?: readonly { readonly usage?: ModelUsage }[];
  }[];
  readonly tiers?: Record<string, { readonly passAt1: number; readonly tasks: number } | undefined>;
  readonly breakdown: Record<string, number>;
}

class LongTasksCompare {
  /** 当前生产者写出的 schema（`longTasksRun.ts` 的同源常量语义）。 */
  public static readonly SCHEMA = 'attestkern-long-task-run/v1';

  /**
   * 历史回执的**只读**兼容 schema。
   *
   * 为什么保留：`bench/` 下已入库的回执是真实模型跑分的证据，由 `github-run.json` 用
   * SHA-256 逐文件锚定——**改一个字就破坏可复核性**。改名批次（`98a047de`）只迁移了
   * 生产者/消费者代码，没有（也不应）重写这些产物；于是它们停在旧 schema 上。
   * 兼容方式因此是「消费者认识旧名」，并在读取时**显式告警**，而不是静默接受。
   */
  public static readonly LEGACY_SCHEMA = 'omni-long-task-run/v1';

  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /** 收集 receipts（csv 路径或目录；目录取 *.json；缺文件即抛）。 */
  public static collect(paths: readonly string[]): readonly { readonly file: string; readonly receipt: LongTaskReceipt }[] {
    const files: string[] = [];
    for (const raw of paths) {
      const path = resolve(raw);
      if (!existsSync(path)) throw new Error(`receipt 不存在：${raw}`);
      if (statSync(path).isDirectory()) {
        const found = readdirSync(path).filter((name) => name.endsWith('.json')).sort()
          .map((name) => join(path, name));
        if (found.length === 0) throw new Error(`目录里没有 receipt JSON：${raw}`);
        files.push(...found);
      } else {
        files.push(path);
      }
    }
    return files.map((file) => {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as LongTaskReceipt;
      LongTasksCompare.assertSchema(file, parsed.schema);
      if (typeof parsed.meta?.model !== 'string' || typeof parsed.aggregate?.passAt1 !== 'number') {
        throw new Error(`${file} 缺少 meta.model / aggregate（不是 longTasksRun 的输出）`);
      }
      return { file, receipt: parsed };
    });
  }

  /**
   * 校验回执 schema。
   *
   * 只接受当前 schema 与**历史只读 schema**；后者告警一次（每条回执一行），
   * 因为它来自改名前的真实跑分、被 `github-run.json` 的 SHA-256 锚定而不可重写。
   *
   * @param file 回执路径（仅用于错误/告警定位）。
   * @param schema 回执里的 schema 字段。
   */
  private static assertSchema(file: string, schema: unknown): void {
    if (schema === LongTasksCompare.SCHEMA) return;
    if (schema === LongTasksCompare.LEGACY_SCHEMA) {
      console.error(`[long-tasks-compare] 兼容读取历史回执（${LongTasksCompare.LEGACY_SCHEMA}）：${file}`);
      return;
    }
    throw new Error(`${file} 不是 ${LongTasksCompare.SCHEMA} receipt（schema=${String(schema)}）`);
  }

  /**
   * 回执的任务表。
   *
   * 缺失即形状回归：原实现在此处会 TypeError（由 `main` 捕获后退出 1）；这里显式 fail-closed，
   * 保持「坏回执不许被当成空任务集放行」的口径。
   *
   * @param receipt 回执。
   * @returns 任务表。
   */
  private static tasksOf(receipt: LongTaskReceipt): NonNullable<LongTaskReceipt['tasks']> {
    if (receipt.tasks === undefined) throw new Error('receipt 缺少 tasks 表（形状回归）');
    return receipt.tasks;
  }

  /** 按 model 分桶（同模型多份 receipt 合并运行数；任务数 = 去重并集）。 */
  public static bucket(items: readonly { readonly file: string; readonly receipt: LongTaskReceipt }[]) {
    const byModel = new Map<string, { provider: string; receipts: LongTaskReceipt[] }>();
    for (const { file, receipt } of items) {
      const key = `${receipt.meta.provider}/${receipt.meta.model}`;
      const bucket = byModel.get(key) ?? { provider: receipt.meta.provider, receipts: [] };
      bucket.receipts.push(receipt);
      byModel.set(key, bucket);
    }
    return [...byModel.entries()].map(([model, bucket]) => {
      const runs = bucket.receipts.reduce((sum, receipt) => sum + receipt.aggregate.runs, 0);
      const successes = bucket.receipts.reduce((sum, receipt) => sum + receipt.aggregate.successes, 0);
      const tokens = bucket.receipts.reduce((sum, receipt) => sum + receipt.aggregate.tokens, 0);
      const taskIds = new Set(bucket.receipts.flatMap((receipt) => LongTasksCompare.tasksOf(receipt).map((task) => task.id)));
      return {
        model,
        tasks: taskIds.size,
        runs,
        passAt1: runs === 0 ? 0 : successes / runs,
        tokens,
        cacheHit: UsageCacheHit.of(bucket.receipts.flatMap((receipt) =>
          (receipt.tasks ?? []).flatMap((task) => (task.runs ?? []).map((run) => run.usage)))),
        breakdown: bucket.receipts.reduce<Record<string, number>>((merged, receipt) => {
          for (const [key, value] of Object.entries(receipt.breakdown ?? {}) as [string, number][]) {
            merged[key] = (merged[key] ?? 0) + value;
          }
          return merged;
        }, {}),
        files: bucket.receipts.map((_, index) => `${model}#${index + 1}`),
      };
    }).sort((left, right) => left.model.localeCompare(right.model));
  }

  public static async main(argv: readonly string[]): Promise<number> {
    if (argv.includes('--paired')) {
      const requireLeft = argv[2] === '--require-left';
      const pin = requireLeft && argv[3] === '--approved-sha256' ? argv[4] : undefined;
      if (argv[0] !== '--paired' || !argv[1] || argv.length !== (requireLeft ? pin ? 5 : 3 : 2)
        || (pin && !/^[0-9a-f]{64}$/u.test(pin))) return 2;
      try {
        const input = resolve(argv[1]);
        const stat = statSync(input);
        if (!stat.isFile() || stat.size > 32 * 1024 * 1024) return 2;
        const bytes = readFileSync(input);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const report = PairedEvaluation.summarize(JSON.parse(bytes.toString('utf8')));
        const approved = pin !== undefined && sha256 === pin;
        const releaseAuthorized = requireLeft && approved && report.ok && report.releaseEligible;
        const mode = requireLeft ? 'require-left' : 'statistics-only';
        process.stdout.write(JSON.stringify({ ...report, sha256, approved, mode, releaseAuthorized }) + '\n');
        if (!report.ok) return 2;
        if (requireLeft) return releaseAuthorized ? 0 : 1;
        return report.safetyFailures.length || report.missing ? 1 : 0;
      } catch {
        process.stderr.write('无法读取配对验收材料，请检查输入文件及 JSON 格式。\n');
        return 2;
      }
    }
    if (argv.includes('--require-left') || argv.includes('--approved-sha256')) {
      process.stderr.write('--require-left 仅可与 --paired 一起使用。\n');
      return 2;
    }
    const receiptsIndex = argv.indexOf('--receipts');
    if (receiptsIndex < 0 || argv[receiptsIndex + 1] === undefined) {
      console.error('[long-tasks-compare] 用法：--receipts <a.json,b.json|目录> [--out <path>]');
      return 2;
    }
    const paths = (argv[receiptsIndex + 1] ?? '').split(',').map((item) => item.trim()).filter(Boolean);
    const outIndex = argv.indexOf('--out');
    const outPath = outIndex >= 0 ? resolve(argv[outIndex + 1] ?? '') : undefined;
    let items;
    let bucketed;
    try {
      items = LongTasksCompare.collect(paths);
      bucketed = LongTasksCompare.bucket(items);
    } catch (error) {
      console.error(`[long-tasks-compare] ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
    console.log('\n多模型对照（按 model 分桶；同模型多 receipt 合并运行数）\n');
    console.log('| 模型 | 任务 | 运行 | pass@1 | tokens | 缓存命中 | 失败拆解 |');
    console.log('| ---- | ---- | ---- | ------ | ------ | -------- | -------- |');
    for (const row of bucketed) {
      const breakdown = (Object.entries(row.breakdown) as [string, number][]).filter(([, value]) => value > 0)
        .map(([key, value]) => `${key}=${String(value)}`).join(' ') || '-';
      console.log(`| ${row.model} | ${String(row.tasks)} | ${String(row.runs)} | ${row.passAt1.toFixed(3)} | ${String(row.tokens)} | ${row.cacheHit} | ${breakdown} |`);
    }
    // 单次 collect 复用（原实现二次读盘）；任务集差异告警（合并呈现的元数据保真）。
    const taskSets = items.map((item) => LongTasksCompare.tasksOf(item.receipt).map((task) => task.id).sort().join(','));
    if (new Set(taskSets).size > 1) {
      console.error('[long-tasks-compare] 警告：各 receipt 的任务集不一致，tasks 计数为去重并集');
    }
    const tiersNote = items
      .filter((item) => item.receipt.tiers !== undefined && Object.keys(item.receipt.tiers ?? {}).length > 0);
    if (tiersNote.length > 0) {
      console.log('\n难度分档 pass@1（R5 证据链；区分度判据 = L2/L3 < 1.0）:');
      for (const { file, receipt } of tiersNote) {
        const tiers = receipt.tiers ?? {};
        const cells = (['L1', 'L2', 'L3'] as const)
          .filter((tier) => tiers[tier] !== undefined)
          .map((tier) => `${tier}=${(tiers[tier]?.passAt1 ?? 0).toFixed(3)}`)
          .join(' / ');
        console.log(`- ${receipt.meta.model}（${file}）: ${cells}`);
      }
    }
    if (outPath !== undefined) {
      mkdirSync(dirname(outPath), { recursive: true });
      const report = {
        schema: 'attestkern-long-task-compare/v1',
        generatedAt: new Date().toISOString(),
        models: bucketed,
      };
      writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
      console.log(`\n对照报告已落盘：${outPath}`);
    }
    return 0;
  }

  public static isMain(): boolean {
    if (process.argv[1] === undefined) return false;
    const entry = resolve(process.argv[1]);
    const self = resolve(fileURLToPath(import.meta.url));
    return entry.toLowerCase() === self.toLowerCase();
  }
}

if (LongTasksCompare.isMain()) {
  process.exitCode = await LongTasksCompare.main(process.argv.slice(2));
}
