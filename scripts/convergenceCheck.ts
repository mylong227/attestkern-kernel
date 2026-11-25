/**
 * 漂移预算门禁（`npm run drift:check`）——把「系统在变胖」变成可执行红灯。
 *
 * ## 为什么替换掉旧的行数上限（2026-11-22 收敛）
 *
 * 旧 `planCheck.ts` 的 `m4-source-lines` 只锁一个数字，且上限从 112K 一路抬到 169K，
 * 每次提额都在判据标题里写一段辩护词——一个从未拒绝过增长的约束，唯一功能是
 * **强制为增长写叙事**。本门禁把它换成**多维棘轮**：
 *
 *  - 每个指标一个预算（`defaults/convergence-budget.json`，单一来源）；
 *  - 实测 > 预算即红；`--update` 只能**下调**（上调必须显式 `--force` 并留下 diff）；
 *  - 指标覆盖「代码体量 / 公开面 / 配置面 / 回合复杂度 / 测试形态 / 文档体量 / 门禁数量」
 *    七个真正会漂移的维度，而不是一行 `.includes()` 的自证。
 *
 * ## 指标选取口径
 *
 *  - 全部从仓库事实**实测**（源码 / package.json / tests / docs / scripts），不读账本；
 *  - 行数口径与 `arch:check` / `reachability.ts` 一致（`split('\n').length`，物理行）；
 *  - `reach.indexUnreachableLines` 是「从 `src/index.ts` 单根不可达」的历史口径——
 *    它不会被「把所有内部模块都写成 exports 子路径」这种玩法洗白（子路径只影响
 *    entries 口径，不影响 index 口径）。
 *
 * ## 纪律
 *
 * - 预算缺失 / 形状不符 / 出现未知指标一律 fail-closed（删指标必须同步删预算）；
 * - 新指标默认预算 = 当前实测值，之后只降不升；
 * - 本门禁不产出文档数字：文档里不得再写会随代码变化的计数（写了也没人替你改）。
 *
 * 用法：
 *   node scripts/convergenceCheck.ts            # 校验
 *   node scripts/convergenceCheck.ts --update   # 按实测下调预算（拒绝上调）
 *   node scripts/convergenceCheck.ts --update --force  # 显式接受上调（需在提交说明里写理由）
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CommentStripper } from './lib/commentStripper.ts';
import { SourceGraph } from './lib/sourceGraph.ts';
import { ReachabilityAudit } from './reachability.ts';

/** 一个可预算指标：id、展示名、单位与实测函数。 */
interface DriftMetric {
  readonly id: string;
  readonly label: string;
  readonly unit: string;
  readonly measure: (root: string) => number;
}

/** 单个指标的预算。 */
interface BudgetEntry {
  /** 允许的最大值；实测不得超过。 */
  readonly max: number;
  /** 预算依据（一句话；只写口径，不写编年史）。 */
  readonly note: string;
}

/** 预算文件形状（`defaults/convergence-budget.json`）。 */
interface BudgetFile {
  readonly version: number;
  readonly updatedAt: string;
  readonly metrics: Readonly<Record<string, BudgetEntry>>;
}

/** 一次实测结果行。 */
interface DriftRow {
  readonly id: string;
  readonly label: string;
  readonly unit: string;
  readonly actual: number;
  readonly max: number;
}

/** 源码文本缓存（同一 root 只读一次；避免每个指标重复 walk）。 */
interface SourceTexts {
  readonly files: readonly string[];
  readonly texts: ReadonlyMap<string, string>;
}

export class ConvergenceCheck {
  /** 预算文件（相对仓库根；唯一事实源）。 */
  public static readonly BUDGET_PATH = 'defaults/convergence-budget.json';

  /** 指标表（数据 + 组合子；顺序即输出顺序）。 */
  private static readonly METRICS: readonly DriftMetric[] = [
    {
      id: 'src.lines',
      label: '源码物理行',
      unit: '行',
      measure: (root) => ConvergenceCheck.srcLinesOf(root),
    },
    {
      id: 'src.files',
      label: '源码文件',
      unit: '个',
      measure: (root) => ConvergenceCheck.srcTextsOf(root).files.length,
    },
    {
      id: 'src.exportClasses',
      label: '导出类',
      unit: '个',
      measure: (root) =>
        [...ConvergenceCheck.srcTextsOf(root).texts.values()].reduce(
          (total, text) => total + (text.match(/^export (?:abstract )?class /gm) ?? []).length,
          0,
        ),
    },
    {
      id: 'pkg.subpaths',
      label: 'exports 子路径',
      unit: '条',
      measure: (root) => Object.keys(ConvergenceCheck.packageOf(root).exports ?? {}).length,
    },
    {
      id: 'config.envNames',
      label: '唯一 OMNI_* 名',
      unit: '个',
      measure: (root) => ConvergenceCheck.envNamesOf(root).length,
    },
    {
      id: 'config.envSites',
      label: 'process.env 直读',
      unit: '处',
      measure: (root) =>
        [...ConvergenceCheck.srcTextsOf(root).texts.values()].reduce(
          (total, text) => total + (CommentStripper.strip(text).match(/process\.env/g) ?? []).length,
          0,
        ),
    },    {
      id: 'config.bareReads',
      label: 'runtime.config 直读（未走分区）',
      unit: '处',
      measure: (root) =>
        [...ConvergenceCheck.srcTextsOf(root).texts.values()].reduce(
          (total, text) =>
            total + (CommentStripper.strip(text).match(/\.runtime\.config\.[A-Za-z0-9_]+/g) ?? []).length,
          0,
        ),
    },
    {
      id: 'config.fields',
      label: '配置字段（顶层+解析后）',
      unit: '个',
      measure: (root) =>
        ConvergenceCheck.readonlyFieldsOf(root, 'src/contracts/ports/config/omniHarnessConfig.ts') +
        ConvergenceCheck.readonlyFieldsOf(root, 'src/contracts/ports/config/resolvedConfig.ts'),
    },
    {
      id: 'core.turnRunnerOptions',
      label: '回合可选协作者',
      unit: '项',
      measure: (root) => ConvergenceCheck.turnRunnerOptionsOf(root),
    },
    {
      id: 'tests.sourceText',
      label: '断言源码文本的测试',
      unit: '个文件',
      measure: (root) => ConvergenceCheck.sourceTextTestsOf(root),
    },
    {
      id: 'docs.bytes',
      label: '活文档体积',
      unit: '字节',
      measure: (root) => ConvergenceCheck.docBytesOf(root),
    },
    {
      id: 'scripts.lines',
      label: '门禁脚本物理行',
      unit: '行',
      measure: (root) => ConvergenceCheck.scriptLinesOf(root),
    },
    {
      id: 'verify.gates',
      label: 'verify 串联门禁',
      unit: '道',
      measure: (root) =>
        (ConvergenceCheck.packageOf(root).scripts?.verify?.match(/npm run /g) ?? []).length,
    },
    {
      id: 'reach.indexUnreachableLines',
      label: 'index 单根不可达行',
      unit: '行',
      measure: (root) => ReachabilityAudit.build(root).unreachableLines,
    },
  ];

  /** 源码文本缓存（root → 文件与文本；脚本单进程内有效）。 */
  private static readonly srcCache = new Map<string, SourceTexts>();

  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 计算全部指标。
   *
   * @param root 仓库根。
   * @returns 指标 id → 实测值。
   */
  private static measureAll(root: string): ReadonlyMap<string, number> {
    const out = new Map<string, number>();
    for (const metric of ConvergenceCheck.METRICS) out.set(metric.id, metric.measure(root));
    return out;
  }
  /**
   * 读取预算文件（缺失 / 坏 JSON / 形状不符一律抛错）。
   *
   * @param root 仓库根。
   * @returns 预算文件内容。
   */
  public static loadBudget(root: string): BudgetFile {
    const path = join(root, ConvergenceCheck.BUDGET_PATH);
    if (!existsSync(path)) {
      throw new Error(
        `缺少 ${ConvergenceCheck.BUDGET_PATH}：先运行 node scripts/convergenceCheck.ts --update 建立基线`,
      );
    }
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof raw !== 'object' || raw === null) throw new Error(`${ConvergenceCheck.BUDGET_PATH} 不是对象`);
    const record = raw as Record<string, unknown>;
    if (typeof record['version'] !== 'number') throw new Error(`${ConvergenceCheck.BUDGET_PATH} 缺 version`);
    if (typeof record['updatedAt'] !== 'string') {
      throw new Error(`${ConvergenceCheck.BUDGET_PATH} 缺 updatedAt`);
    }
    if (typeof record['metrics'] !== 'object' || record['metrics'] === null) {
      throw new Error(`${ConvergenceCheck.BUDGET_PATH} 缺 metrics`);
    }
    const metrics: Record<string, BudgetEntry> = {};
    for (const [id, value] of Object.entries(record['metrics'] as Record<string, unknown>)) {
      if (typeof value !== 'object' || value === null) throw new Error(`预算 ${id} 不是对象`);
      const entry = value as Record<string, unknown>;
      if (typeof entry['max'] !== 'number' || !Number.isFinite(entry['max'])) {
        throw new Error(`预算 ${id}.max 不是有限数字`);
      }
      metrics[id] = {
        max: entry['max'],
        note: typeof entry['note'] === 'string' ? entry['note'] : '',
      };
    }
    return {
      version: record['version'],
      updatedAt: record['updatedAt'],
      metrics,
    };
  }
  /**
   * 纯比较：预算缺失 / 未知指标 / 实测超预算 → 问题列表。
   *
   * @param rows 实测行（id / actual）。
   * @param budget 预算。
   * @returns 问题列表（空 = 通过）。
   */
  public static problemsOf(
    rows: readonly { readonly id: string; readonly actual: number }[],
    budget: BudgetFile,
  ): string[] {
    const problems: string[] = [];
    const known = new Set(rows.map((row) => row.id));
    for (const id of Object.keys(budget.metrics)) {
      if (!known.has(id)) {
        problems.push(`预算含未知指标「${id}」——指标已删除时请同步删除预算（--update 会清理）`);
      }
    }
    for (const row of rows) {
      const entry = budget.metrics[row.id];
      if (entry === undefined) {
        problems.push(`指标「${row.id}」缺少预算——新增指标必须 --update 建立基线`);
        continue;
      }
      if (row.actual > entry.max) {
        problems.push(`「${row.id}」实测 ${String(row.actual)} > 预算 ${String(entry.max)}`);
      }
    }
    return problems;
  }
  /**
   * 计算全部实测行（预算与实测配对）。
   *
   * @param root 仓库根。
   * @param budget 预算（可缺指标；缺时 max = actual，仅用于展示）。
   * @returns 行列表。
   */
  public static rowsOf(root: string, budget?: BudgetFile): DriftRow[] {
    const actual = ConvergenceCheck.measureAll(root);
    return ConvergenceCheck.METRICS.map((metric) => {
      const value = actual.get(metric.id) ?? 0;
      return {
        id: metric.id,
        label: metric.label,
        unit: metric.unit,
        actual: value,
        max: budget?.metrics[metric.id]?.max ?? value,
      };
    });
  }
  /**
   * 构造下一版预算：只降不升；`--force` 才允许上调。
   *
   * @param rows 实测行。
   * @param current 现有预算（可为空）。
   * @param force 是否允许上调。
   * @returns 新预算与新问题列表（上调被拒时问题非空）。
   */
  public static nextBudgetOf(
    rows: readonly DriftRow[],
    current: BudgetFile | undefined,
    force: boolean,
  ): { budget: BudgetFile; problems: string[] } {
    const metrics: Record<string, BudgetEntry> = {};
    const problems: string[] = [];
    for (const row of rows) {
      const previous = current?.metrics[row.id];
      if (previous !== undefined && row.actual > previous.max && !force) {
        problems.push(
          `「${row.id}」上调被拒绝：${String(previous.max)} → ${String(row.actual)}（确需上调请显式 --force 并在提交说明写理由）`,
        );
        metrics[row.id] = previous;
        continue;
      }
      const max =
        previous === undefined || force ? row.actual : Math.min(previous.max, row.actual);
      metrics[row.id] = { max, note: previous?.note ?? '' };
    }
    return {
      budget: {
        version: 1,
        updatedAt: new Date().toISOString().slice(0, 10),
        metrics,
      },
      problems,
    };
  }
  /**
   * 写预算文件（键序与指标表一致，2 空格缩进 + 末尾换行）。
   *
   * @param root 仓库根。
   * @param budget 预算。
   * @returns 无返回值。
   */
  public static writeBudget(root: string, budget: BudgetFile): void {
    writeFileSync(
      join(root, ConvergenceCheck.BUDGET_PATH),
      `${JSON.stringify(budget, null, 2)}\n`,
      'utf8',
    );
  }
  /**
   * 渲染表格（等宽列；中文宽度按 2 计，保证终端可读）。
   *
   * @param rows 实测行。
   * @returns 多行文本。
   */
  public static render(rows: readonly DriftRow[]): string {
    const widthOf = (text: string): number =>
      [...text].reduce((total, char) => total + (char.charCodeAt(0) > 0x7f ? 2 : 1), 0);
    const pad = (text: string, width: number): string =>
      text + ' '.repeat(Math.max(0, width - widthOf(text)));
    const header = ['指标', '预算', '实测', '余量'];
    const body = rows.map((row) => [
      `${row.id}（${row.label}）`,
      String(row.max),
      String(row.actual),
      String(row.max - row.actual),
    ]);
    const widths = header.map((cell, index) =>
      Math.max(widthOf(cell), ...body.map((line) => widthOf(line[index] ?? ''))),
    );
    const line = (cells: readonly string[]): string =>
      cells.map((cell, index) => pad(cell, widths[index] ?? 0)).join('  ');
    return [line(header), line(widths.map((width) => '-'.repeat(width))), ...body.map((cells) => line(cells))].join(
      '\n',
    );
  }
  /**
   * CLI 入口。
   *
   * @param argv 参数（不含 node 与脚本路径；`--update` / `--force` / 可选根目录）。
   * @returns 退出码（0 绿 / 1 红）。
   */
  public static run(argv: readonly string[]): number {
    const positional = argv.find((argument) => !argument.startsWith('--'));
    const root = resolve(positional ?? '.');
    const update = argv.includes('--update');
    const force = argv.includes('--force');
    let current: BudgetFile | undefined;
    try {
      current = ConvergenceCheck.loadBudget(root);
    } catch (error) {
      if (!update) {
        console.error(`[drift:check] 失败 —— ${error instanceof Error ? error.message : String(error)}`);
        return 1;
      }
    }
    const rows = ConvergenceCheck.rowsOf(root, current);
    if (update) {
      const next = ConvergenceCheck.nextBudgetOf(rows, current, force);
      if (next.problems.length > 0) {
        console.error('[drift:check] 预算上调被拒绝：');
        for (const problem of next.problems) console.error(`  - ${problem}`);
        console.error(ConvergenceCheck.render(rows));
        return 1;
      }
      ConvergenceCheck.writeBudget(root, next.budget);
      console.log(`[drift:check] 预算已下调/建立：${ConvergenceCheck.BUDGET_PATH}`);
      console.log(ConvergenceCheck.render(rows));
      return 0;
    }
    if (current === undefined) return 1;
    const problems = ConvergenceCheck.problemsOf(rows, current);
    if (problems.length > 0) {
      console.error(`[drift:check] 失败 —— ${String(problems.length)} 项超预算：`);
      for (const problem of problems) console.error(`  - ${problem}`);
      console.error(ConvergenceCheck.render(rows));
      return 1;
    }
    console.log(ConvergenceCheck.render(rows));
    console.log(
      `[drift:check] OK —— ${String(rows.length)} 项指标全部在预算内（${ConvergenceCheck.BUDGET_PATH}，${current.updatedAt}）`,
    );
    return 0;
  }
  /**
   * 判断本模块是否被 `node scripts/convergenceCheck.ts` 直接执行。
   *
   * @returns 直接执行返回 true；被 import 返回 false。
   */
  public static isMain(): boolean {
    if (process.argv[1] === undefined) return false;
    return (
      resolve(process.argv[1]).toLowerCase() ===
      fileURLToPath(import.meta.url).toLowerCase()
    );
  }

  // -------------------------------------------------------------------------
  // 实测器（每个指标一个 private static 方法；数据表只做组合）
  // -------------------------------------------------------------------------

  /** 读取源码树（带缓存）。 */
  private static srcTextsOf(root: string): SourceTexts {
    const key = resolve(root);
    const cached = ConvergenceCheck.srcCache.get(key);
    if (cached !== undefined) return cached;
    const files = SourceGraph.walkSources(join(key, 'src'), {
      extensions: ['.ts'],
      skipDeclarationFiles: false,
    });
    const texts = new Map<string, string>();
    for (const file of files) texts.set(file, readFileSync(file, 'utf8'));
    const result: SourceTexts = { files, texts };
    ConvergenceCheck.srcCache.set(key, result);
    return result;
  }
  /** 源码物理行（`split('\n').length`，与 arch/reachability 同口径）。 */
  private static srcLinesOf(root: string): number {
    let lines = 0;
    for (const text of ConvergenceCheck.srcTextsOf(root).texts.values()) {
      lines += text.split('\n').length;
    }
    return lines;
  }
  /** 唯一 `OMNI_*` 环境变量名（只统计 env 访问上下文，避免用户文案里的提及虚增）。 */
  private static envNamesOf(root: string): string[] {
    const names = new Set<string>();
    for (const text of ConvergenceCheck.srcTextsOf(root).texts.values()) {
      for (const line of CommentStripper.strip(text).split('\n')) {
        // 真实 env 访问：process.env / xxx.env / env[...] / env.xxx / ENV_ 常量表。
        if (!/(?:process\.env|\benv\[|\benv\.|ENV_)/.test(line)) continue;
        for (const match of line.matchAll(/\bOMNI_[A-Z0-9_]+\b/g)) names.add(match[0]);
      }
    }
    // 登记表本身是单一来源：即使某变量暂时没有读取点，也计入配置面（新增必须显式登记）。
    const registry = readFileSync(join(root, 'src/kernel/config/kernelEnv.ts'), 'utf8');
    for (const match of CommentStripper.strip(registry).matchAll(/\bOMNI_[A-Z0-9_]+\b/g)) {
      names.add(match[0]);
    }
    return [...names].sort((left, right) => left.localeCompare(right));
  }
  /** 顶层 readonly 字段数（配置面宽度）。 */
  private static readonlyFieldsOf(root: string, relativePath: string): number {
    const text = readFileSync(join(root, relativePath), 'utf8');
    return (text.match(/^\s{2}readonly [A-Za-z0-9_]+\??:/gm) ?? []).length;
  }
  /** `TurnRunnerOptions` 的 readonly 字段数（回合复杂度）。 */
  private static turnRunnerOptionsOf(root: string): number {
    const text = readFileSync(join(root, 'src/kernel/core/turnRunner.ts'), 'utf8');
    const match = /export interface TurnRunnerOptions \{([\s\S]*?)\n\}/.exec(text);
    if (match === null) throw new Error('turnRunner.ts 未找到 TurnRunnerOptions 接口');
    return (match[1]?.match(/^\s{2}readonly [A-Za-z0-9_]+\??:/gm) ?? []).length;
  }
  /** 读源码文本作断言的测试文件数（反硬编码 / lint 冒充测试的体量）。 */
  private static sourceTextTestsOf(root: string): number {
    const files = SourceGraph.walkSources(join(root, 'tests'), {
      extensions: ['.test.ts'],
      skipDeclarationFiles: true,
    });
    let count = 0;
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      if (!/readFileSync/.test(text) || !/(codeOf\(|反硬编码|TextLiteralScan)/.test(text) || !/src\//.test(text)) {
        continue;
      }
      count += 1;
    }
    return count;
  }
  /** 活文档字节数（docs 和 README，统一按 LF 计）。 */
  private static docBytesOf(root: string): number {
    const files = SourceGraph.walkSources(join(root, 'docs'), {
      extensions: ['.md'],
      skipDeclarationFiles: false,
    });
    const readme = join(root, 'README.md');
    if (existsSync(readme)) files.push(readme);
    let bytes = 0;
    for (const file of files) bytes += Buffer.byteLength(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
    return bytes;
  }
  /** 门禁脚本物理行（scripts/**\/*.{ts,mjs}）。 */
  private static scriptLinesOf(root: string): number {
    const files = SourceGraph.walkSources(join(root, 'scripts'), {
      extensions: ['.ts', '.mjs'],
      skipDeclarationFiles: true,
    });
    let lines = 0;
    for (const file of files) lines += readFileSync(file, 'utf8').split('\n').length;
    return lines;
  }
  /** 读 package.json（形状只收用到的字段）。 */
  private static packageOf(root: string): {
    readonly exports?: Readonly<Record<string, unknown>>;
    readonly scripts?: Readonly<Record<string, string>>;
  } {
    const raw: unknown = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    if (typeof raw !== 'object' || raw === null) throw new Error('package.json 不是对象');
    return raw as {
      readonly exports?: Readonly<Record<string, unknown>>;
      readonly scripts?: Readonly<Record<string, string>>;
    };
  }
}

if (ConvergenceCheck.isMain()) {
  process.exit(ConvergenceCheck.run(process.argv.slice(2)));
}
