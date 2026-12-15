#!/usr/bin/env node
/**
 * 行为基准（fixture 完整性 + 参考解机械验收）——`npm run bench:behavior`。
 *
 * ## 它测什么、不测什么
 *
 * - **测**：`scripts/eval/long-tasks/` 的 40 个任务、fixture、验证器与参考解是否仍然自洽
 *   （参考解跑 `verifyCommand` 全部通过），以及这些文件的**内容摘要**是否与基线一致。
 * - **不测**：真实模型的 pass@1 / 成本 / 步数——那需要凭据与模型端点，由
 *   `npm run eval:longtasks`（`scripts/eval/longTasksRun.ts`）执行，绝不 mock 冒充。
 *
 * ## 基线纪律
 *
 * - `bench/behavior-baseline.json` 只存稳定字段：fixture 数量、内容摘要、自检通过数；
 *   不写时间戳/提交号（否则每次运行都漂移）。
 * - `--update` 显式接受当前 fixture 为新基线；`--check` 不一致即红。
 * - 任何 fixture / 验证器 / 参考解改动都必须显式更新基线，否则 CI 红——这是
 *   「评测集悄悄变形」的棘轮。
 *
 * 用法（先 `npm run build`）：
 *   node scripts/behaviorBench.ts             # 打印当前基线并将 --check 作为结果
 *   node scripts/behaviorBench.ts --check     # 与 bench/behavior-baseline.json 比对
 *   node scripts/behaviorBench.ts --update    # 跑自检并写入新基线
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** 基线文件（相对仓库根）。 */
const BASELINE_PATH = join('bench', 'behavior-baseline.json');
/** 任务根（相对仓库根）。 */
const TASKS_DIR = join('scripts', 'eval', 'long-tasks');

/** 基线形状（只收稳定字段）。v2：selfCheck 增按 tier 分桶（R5；旧 v1 缺省并档读取）。 */
interface BehaviorBaseline {
  readonly schema: 'attestkern-behavior-baseline/v2';
  readonly fixtures: {
    readonly count: number;
    readonly digest: string;
  };
  readonly selfCheck: {
    readonly ok: boolean;
    readonly passed: number;
    readonly failed: number;
    /** 按难度分桶（R5）：`byTier[t].passed/failed`。 */
    readonly byTier: Readonly<Record<'L1' | 'L2' | 'L3', { readonly passed: number; readonly failed: number }>>;
  };
}

/** 长任务模块最小面（dist 产物；避免脚本与 src 内部实现耦合）。 */
interface LongTaskCatalogModule {
  readonly LongTaskCatalog: {
    load(tasksDir: string): readonly { readonly id?: string; readonly tier?: string }[];
  };
}

interface LongTaskSelfCheckModule {
  readonly LongTaskSelfCheck: {
    run(options: {
      readonly specs: readonly unknown[];
      readonly tasksDir: string;
      readonly rootDir: string;
    }): Promise<{
      readonly ok: boolean;
      readonly passed: number;
      readonly failed: number;
      readonly items: readonly { readonly id: string; readonly ok: boolean }[];
    }>;
  };
}

/** 递归收集目录下的文件（排除 node_modules/.git）。 */
const collectFiles = (root: string): string[] => {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules' || entry === '.git') continue;
      const absolute = join(dir, entry);
      if (statSync(absolute).isDirectory()) walk(absolute);
      else out.push(absolute);
    }
  };
  walk(root);
  return out;
};

/** 计算目录内容摘要（路径 + 字节；排序保证确定性）。 */
const digestOf = (root: string): string => {
  const hash = createHash('sha256');
  const files = collectFiles(root)
    .map((file) => ({ file, rel: relative(root, file).split('\\').join('/') }))
    .sort((left, right) => left.rel.localeCompare(right.rel));
  for (const { file, rel } of files) {
    hash.update(rel);
    hash.update('\0');
    hash.update(readFileSync(file));
    hash.update('\0');
  }
  return hash.digest('hex');
};

/** 行为基准执行器。 */
class BehaviorBench {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 构建当前基线（跑自检，不写盘）。
   *
   * @param root 仓库根。
   * @returns 基线对象。
   */
  private static async build(root: string): Promise<BehaviorBaseline> {
    const catalogPath = join(root, 'dist', 'kernel', 'eval', 'longTaskCatalog', 'longTaskCatalog.js');
    const selfCheckPath = join(root, 'dist', 'kernel', 'eval', 'longTaskCatalog', 'longTaskSelfCheck.js');
    for (const path of [catalogPath, selfCheckPath]) {
      if (!existsSync(path)) throw new Error(`缺少 ${path}——先执行 npm run build`);
    }
    const catalogModule = (await import(pathToFileURL(catalogPath).href)) as LongTaskCatalogModule;
    const selfCheckModule = (await import(pathToFileURL(selfCheckPath).href)) as LongTaskSelfCheckModule;
    const tasksDir = join(root, TASKS_DIR);
    const specs = catalogModule.LongTaskCatalog.load(tasksDir);
    const temp = mkdtempSync(join(tmpdir(), 'attestkern-behavior-bench-'));
    try {
      const report = await selfCheckModule.LongTaskSelfCheck.run({ specs, tasksDir, rootDir: temp });
      // R5：按 tier 分桶（spec.tier 缺省 L1；items 与 specs 按 id 对齐——自检含缺参考解任务）。
      const tierOf = new Map(specs.map((spec) => [spec.id ?? '', spec.tier ?? 'L1']));
      const byTier: Record<'L1' | 'L2' | 'L3', { passed: number; failed: number }> = {
        L1: { passed: 0, failed: 0 },
        L2: { passed: 0, failed: 0 },
        L3: { passed: 0, failed: 0 },
      };
      for (const item of report.items) {
        const tier = (tierOf.get(item.id) ?? 'L1') as 'L1' | 'L2' | 'L3';
        if (item.ok) byTier[tier].passed += 1;
        else byTier[tier].failed += 1;
      }
      return {
        schema: 'attestkern-behavior-baseline/v2',
        fixtures: { count: specs.length, digest: digestOf(tasksDir) },
        selfCheck: {
          ok: report.ok,
          passed: report.passed,
          failed: report.failed,
          byTier,
        },
      };
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }

  /**
   * 读取基线（缺失/坏 JSON 抛错，fail-closed）。
   *
   * @param root 仓库根。
   * @returns 基线对象。
   */
  private static readBaseline(root: string): BehaviorBaseline {
    const path = join(root, BASELINE_PATH);
    if (!existsSync(path)) {
      throw new Error(`缺少 ${BASELINE_PATH}——运行 node scripts/behaviorBench.ts --update 建立基线`);
    }
    return JSON.parse(readFileSync(path, 'utf8')) as BehaviorBaseline;
  }

  /**
   * CLI 入口。
   *
   * @param argv 参数（`--update` / `--check` / 可选根目录）。
   * @returns 退出码（0 绿 / 1 红）。
   */
  public static async run(argv: readonly string[]): Promise<number> {
    const positional = argv.find((argument) => !argument.startsWith('--'));
    const root = resolve(positional ?? '.');
    const update = argv.includes('--update');
    const check = argv.includes('--check') || !update;
    try {
      const current = await BehaviorBench.build(root);
      if (update) {
        const target = join(root, BASELINE_PATH);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, `${JSON.stringify(current, null, 2)}\n`, 'utf8');
        console.log(`[behavior] 基线已写入 ${BASELINE_PATH}`);
        console.log(JSON.stringify(current, null, 2));
        return 0;
      }
      const baseline = BehaviorBench.readBaseline(root);
      const same = JSON.stringify(current) === JSON.stringify(baseline);
      console.log(JSON.stringify(current, null, 2));
      if (!check) return 0;
      if (same) {
        console.log('[behavior] OK —— fixture 摘要与参考解自检与基线一致');
        return 0;
      }
      console.error('[behavior] FAIL —— 与基线不一致（fixture/验证器/参考解改动需显式 --update）');
      console.error(`基线：${JSON.stringify(baseline)}`);
      return 1;
    } catch (error) {
      console.error(`[behavior] 失败：${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  }
}

if (process.argv[1] !== undefined) {
  const entry = resolve(process.argv[1]);
  const self = resolve(fileURLToPath(import.meta.url));
  if (entry.toLowerCase() === self.toLowerCase()) {
    process.exit(await BehaviorBench.run(process.argv.slice(2)));
  }
}
