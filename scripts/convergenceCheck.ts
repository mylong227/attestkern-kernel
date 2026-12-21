/**
 * 漂移预算门禁（`npm run drift:check`）：每个指标一个预算（`defaults/convergence-budget.json`），
 * 实测 > 预算即红；`--update` 只能下调（上调须 `--update --force --reason "<理由>"`）。指标全部从仓库事实实测。
 * 用法：`node scripts/convergenceCheck.ts [--update [--force --reason "<text>"]]`。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { V8IgnoreIndex } from './v8IgnoreIndex.ts';
import { SourceTextTestScanner } from './lib/sourceTextTestScanner.ts';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CommentStripper } from './lib/commentStripper.ts';
import { SourceGraph } from './lib/sourceGraph.ts';
import { ReachabilityAudit } from './reachability.ts';
import { SourceFileCache } from './lib/sourceFileCache.ts';
import { ProcessEnvSiteScanner } from './lib/processEnvSiteScanner.ts';
import { RuntimeConfigReadScanner } from './lib/runtimeConfigReadScanner.ts';
import { BareThrowScanner } from './lib/bareThrowScanner.ts';
import { VerifyGates } from './lib/verifyGates.ts';
import type { SourceFile } from 'typescript-legacy';
import type { DriftMetric } from "./convergenceCheck/driftMetric.ts";
import type { BudgetEntry } from "./convergenceCheck/budgetEntry.ts";
import type { BudgetFile } from "./convergenceCheck/budgetFile.ts";
import type { DriftRow } from "./convergenceCheck/driftRow.ts";
import type { SourceTexts } from "./convergenceCheck/sourceTexts.ts";

export class ConvergenceCheck {
  /** 预算文件（相对仓库根；唯一事实源）。 */
  public static readonly BUDGET_PATH = 'defaults/convergence-budget.json';

  /** 唯一允许直读 `process.env` 的文件（与 boundary 规则 8 同口径，不计入 envSites）。 */
  /** `--force` 上调必须携带理由的参数名。 */
  private static readonly REASON_FLAG = '--reason';

  /** 指标表（数据 + 组合子；顺序即输出顺序）。 */
  private static readonly METRICS: readonly DriftMetric[] = [
    {
      id: 'src.lines',
      label: '源码物理行',
      unit: '行',
      measure: (root) => ConvergenceCheck.srcLinesOf(root),
      observeOnly: true,
    },
    {
      id: 'src.files',
      label: '源码文件',
      unit: '个',
      measure: (root) => ConvergenceCheck.srcTextsOf(root).files.length,
      observeOnly: true,
    },
    {
      id: 'src.exportClasses',
      label: '导出类',
      unit: '个',
      measure: (root) => ConvergenceCheck.srcMatchesOf(root, /^export (?:abstract )?class /gm),
      observeOnly: true,
    },
    {
      id: 'pkg.subpaths',
      label: 'exports 子路径',
      unit: '条',
      measure: (root) => Object.keys(ConvergenceCheck.packageOf(root).exports ?? {}).length,
    },
    {
      id: 'config.envNames',
      label: '唯一 ATTESTKERN_* 名',
      unit: '个',
      measure: (root) => ConvergenceCheck.envNamesOf(root).length,
    },
    {
      id: 'config.envSites',
      label: 'process.env 直读',
      unit: '处',
      measure: (root) => ConvergenceCheck.envSitesOf(root),
    },
    {
      id: 'config.bareReads',
      label: 'runtime.config 直读（未走分区）',
      unit: '处',
      measure: (root) => ConvergenceCheck.bareReadsOf(root),
    },
    {
      id: 'config.fields',
      label: '配置字段（顶层+解析后）',
      unit: '个',
      measure: (root) =>
        ConvergenceCheck.readonlyFieldsOf(root, 'src/contracts/ports/config/attestConfig.ts') +
        ConvergenceCheck.readonlyFieldsOf(root, 'src/contracts/ports/config/resolvedConfig.ts'),
    },
    {
      id: 'core.turnWiringFields',
      label: '回合装配字段（含嵌套组）',
      unit: '项',
      measure: (root) => ConvergenceCheck.turnWiringFieldsOf(root),
    },
    {
      id: 'core.turnLedgerWriters',
      label: '回合账本之外的用量累加语句',
      unit: '处',
      measure: (root) => ConvergenceCheck.srcMatchesOf(root, /\b(?:measuredTokens|usageTokens|spentTokens)\s*(?:\+=|=[^=;]*\+)|\+=\s*(?:[\w.]+\.)?(?:measuredTokens|usageTokens|totalTokens)\b/g, true),
    },
    {
      id: 'errors.bareThrows',
      label: '裸 throw new Error（未带机读码）',
      unit: '处',
      measure: (root) => ConvergenceCheck.bareThrowsOf(root),
    },
    {
      id: 'errors.unknownSites',
      label: '未分类 UNKNOWN 错误码',
      unit: '处',
      measure: (root) => ConvergenceCheck.srcMatchesOf(root, /ErrorCode\.UNKNOWN/g, true),
    },
    {
      id: 'tests.sourceText',
      label: '断言源码文本的测试',
      unit: '个文件',
      measure: (root) => ConvergenceCheck.sourceTextTestsOf(root),
    },
    {
      // 2026-12-12 CR P3-2：覆盖率豁免必须可计量——否则「新增未测分支 → 加一行注释」永远绿灯，
      // 而 AGENTS.md §10 要求每种漂移都必须是 drift:check 里一个可实测指标（只降不升）。
      id: 'tests.v8Ignores',
      label: 'v8 ignore 指令（覆盖率豁免）',
      unit: '处',
      measure: (root) => ConvergenceCheck.srcMatchesOf(root, /\/\*\s*v8 ignore\b/g),
    },
    {
      // P0-C：豁免可计数还不够——每一处必须有机读分类与证据，否则仍是"加注释换绿门"。
      id: 'tests.v8IgnoreUnindexed',
      label: '未索引/失效的 v8 ignore 豁免',
      unit: '处',
      measure: (root) => new V8IgnoreIndex(root).unindexedCount(),
    },
    {
      id: 'docs.bytes',
      label: '活文档体积',
      unit: '字节',
      measure: (root) => ConvergenceCheck.docBytesOf(root),
      observeOnly: true,
    },
    {
      id: 'scripts.lines',
      label: '门禁脚本物理行',
      unit: '行',
      measure: (root) => ConvergenceCheck.scriptLinesOf(root),
      observeOnly: true,
    },
    {
      id: 'verify.gates',
      label: 'verify 串联门禁',
      unit: '道',
      measure: (root) => ConvergenceCheck.verifyGatesOf(root),
    },
    {
      id: 'verify.checks',
      label: 'verify 叶子检查（递归）',
      unit: '项',
      measure: (root) => ConvergenceCheck.verifyChecksOf(root),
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

  /** 计算全部指标（id → 实测值）。 */
  private static measureAll(root: string): ReadonlyMap<string, number> {
    const out = new Map<string, number>();
    for (const metric of ConvergenceCheck.METRICS) out.set(metric.id, metric.measure(root));
    return out;
  }
  /** 读取预算文件（缺失 / 坏 JSON / 形状不符一律抛错）。 */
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
    rows: readonly Pick<DriftRow, 'id' | 'actual' | 'observeOnly'>[],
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
      if (row.observeOnly === true) continue;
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
        ...(metric.observeOnly === true ? { observeOnly: true } : {}),
      };
    });
  }
  /**
   * 构造下一版预算：只降不升；`--force` 才允许上调，且必须携带 `--reason`。
   *
   * note 只写口径/理由（`理由：<text>`），不再把「--force 上调 old→new」编年史追加进去；
   * 历史保留在 git。无 force 时 note 原样保留，同样不追加叙事。
   *
   * @param rows 实测行。
   * @param current 现有预算（可为空）。
   * @param force 是否允许上调。
   * @param reason `--force` 的必要理由（force 为 true 时不可为空）。
   * @returns 新预算与新问题列表（上调被拒 / 缺理由时问题非空）。
   */
  public static nextBudgetOf(
    rows: readonly DriftRow[],
    current: BudgetFile | undefined,
    force: boolean,
    reason?: string,
  ): { budget: BudgetFile; problems: string[] } {
    const metrics: Record<string, BudgetEntry> = {};
    const problems: string[] = [];
    const today = new Date().toISOString().slice(0, 10);
    const normalizedReason = (reason ?? '').trim().replace(/\s+/gu, ' ');
    if (force && normalizedReason === '') {
      return {
        budget: { version: 1, updatedAt: today, metrics: {} },
        problems: [
          '--update --force 必须带 --reason "<理由>"（简要说明为何旧预算不可达；历史留在 git）',
        ],
      };
    }
    if (current === undefined && !force) {
      return {
        budget: { version: 1, updatedAt: today, metrics: {} },
        problems: [
          '预算文件缺失：drift:update 拒绝从零自举（确需初始化请显式 --update --force --reason "<理由>"）',
        ],
      };
    }
    for (const row of rows) {
      if (row.observeOnly === true) continue;
      const previous = current?.metrics[row.id];
      if (previous !== undefined && row.actual > previous.max && !force) {
        problems.push(
          `「${row.id}」上调被拒绝：${String(previous.max)} → ${String(row.actual)}（确需上调请显式 --force --reason "<理由>"）`,
        );
        metrics[row.id] = previous;
        continue;
      }
      const max =
        previous === undefined || force ? row.actual : Math.min(previous.max, row.actual);
      const needsReason =
        force && (previous === undefined || row.actual > previous.max);
      metrics[row.id] = {
        max,
        note: needsReason ? `理由：${normalizedReason}` : (previous?.note ?? ''),
      };
    }
    return {
      budget: {
        version: 1,
        updatedAt: today,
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
      row.observeOnly === true ? '观察' : String(row.max),
      String(row.actual),
      row.observeOnly === true ? '—' : String(row.max - row.actual),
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
   * 解析 CLI 参数：位置参数是仓库根；`--reason <text>` / `--reason=<text>` 的值不得被当成根。
   *
   * @param argv 参数（不含 node 与脚本路径）。
   * @returns 归一后的选项。
   */
  private static optionsOf(argv: readonly string[]): {
    readonly root: string;
    readonly update: boolean;
    readonly force: boolean;
    readonly reason: string | undefined;
  } {
    let positional: string | undefined;
    let reason: string | undefined;
    for (let index = 0; index < argv.length; index += 1) {
      const argument = argv[index] ?? '';
      if (argument === ConvergenceCheck.REASON_FLAG) {
        const value = argv[index + 1];
        if (value !== undefined && !value.startsWith('--')) {
          reason = value;
          index += 1;
        }
        continue;
      }
      if (argument.startsWith(`${ConvergenceCheck.REASON_FLAG}=`)) {
        reason = argument.slice(ConvergenceCheck.REASON_FLAG.length + 1);
        continue;
      }
      if (argument.startsWith('--')) continue;
      if (positional === undefined) positional = argument;
    }
    return {
      root: resolve(positional ?? '.'),
      update: argv.includes('--update'),
      force: argv.includes('--force'),
      reason,
    };
  }
  /**
   * CLI 入口。
   *
   * @param argv 参数（不含 node 与脚本路径；`--update` / `--force` / `--reason <text>` / 可选根目录）。
   * @returns 退出码（0 绿 / 1 红）。
   */
  public static run(argv: readonly string[]): number {
    const options = ConvergenceCheck.optionsOf(argv);
    const { root, update, force, reason } = options;
    if (update && force && (reason === undefined || reason.trim() === '')) {
      console.error(
        '[drift:check] 失败 —— --update --force 必须带 --reason "<理由>"（说明为何旧预算不可达）；拒绝写盘',
      );
      return 1;
    }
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
    const scannedFiles = rows.find((row) => row.id === 'src.files')?.actual ?? 0;
    if (scannedFiles === 0) {
      console.error('[drift:check] 失败 —— 源码扫描面为空（0 文件时所有指标都是 0，不得判 OK）');
      return 1;
    }
    if (update) {
      const next = ConvergenceCheck.nextBudgetOf(rows, current, force, reason);
      if (next.problems.length > 0) {
        console.error('[drift:check] 预算未更新：');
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
  /** 源码树里某模式的命中总数（`strip` 为 true 时先去注释）。 */
  private static srcMatchesOf(root: string, pattern: RegExp, strip = false): number {
    let total = 0;
    for (const text of ConvergenceCheck.srcTextsOf(root).texts.values()) {
      total += ((strip ? CommentStripper.strip(text) : text).match(pattern) ?? []).length;
    }
    return total;
  }
  /** 唯一 `ATTESTKERN_*` 环境变量名（只统计 env 访问上下文，避免用户文案里的提及虚增）。 */
  private static envNamesOf(root: string): string[] {
    const names = new Set<string>();
    for (const text of ConvergenceCheck.srcTextsOf(root).texts.values()) {
      for (const line of CommentStripper.strip(text).split('\n')) {
        // 真实 env 访问：process.env / xxx.env / env[...] / env.xxx / ENV_ 常量表。
        if (!/(?:process\.env|\benv\[|\benv\.|ENV_)/.test(line)) continue;
        for (const match of line.matchAll(/\bATTESTKERN_[A-Z0-9_]+\b/g)) names.add(match[0]);
      }
    }
    // 登记表本身是单一来源：即使某变量暂时没有读取点，也计入配置面（新增必须显式登记）。
    // 阶段3.4-c3-b：ENV 表归契约层，旧 kernelEnv 路径降 facade，扫描点随实现迁移。
    const registry = readFileSync(join(root, 'src/contracts/ports/config/envName.ts'), 'utf8');
    for (const match of CommentStripper.strip(registry).matchAll(/\bATTESTKERN_[A-Z0-9_]+\b/g)) {
      names.add(match[0]);
    }
    return [...names].sort((left, right) => left.localeCompare(right));
  }
  /** 顶层 readonly 字段数（配置面宽度）。 */
  private static readonlyFieldsOf(root: string, relativePath: string): number {
    const text = readFileSync(join(root, relativePath), 'utf8');
    return (text.match(/^\s{2}readonly [A-Za-z0-9_]+\??:/gm) ?? []).length;
  }
  /**
   * 回合装配字段总数（含嵌套组）：旧口径只数 TurnRunnerOptions 顶层，协作对象塞进
   * services/completion/policy 后总数可以不降反升。改为四处之和，定义修正后棘轮才有意义。
   */
  private static turnWiringFieldsOf(root: string): number {
    let total = 0;
    for (const file of [
      'src/kernel/core/turnRunner/turnRunnerOptions.ts',
      'src/kernel/core/turnRunner/turnServices.ts',
      'src/kernel/core/turnRunner/turnCompletionServices.ts',
    ]) {
      total += ConvergenceCheck.readonlyFieldsOf(root, file);
    }
    const policy = readFileSync(join(root, 'src/kernel/core/turn/turnPolicy.ts'), 'utf8');
    return total + (policy.match(/public readonly /g) ?? []).length;
  }
  /**
   * 对每个源文件做一次 AST 计数（共享 parse 缓存；可排除唯一允许的 env 入口）。
   *
   * @param root 仓库根。
   * @param count 单文件计数（各扫描器提供）。
   * @param excludedPath 需要排除的仓库相对路径（`/` 分隔）。
   * @returns 计数总和。
   */
  private static astSitesOf(
    root: string,
    count: (source: SourceFile) => number,
    excludedPath?: string,
  ): number {
    let total = 0;
    const projectRoot = resolve(root);
    for (const [file, text] of ConvergenceCheck.srcTextsOf(root).texts) {
      if (excludedPath !== undefined) {
        const relativePath = relative(projectRoot, file).split('\\').join('/');
        if (relativePath === excludedPath) continue;
      }
      total += count(SourceFileCache.parse(file, text, false));
    }
    return total;
  }
  /**
   * `process.env` 直读点（AST；注释/字符串里的提及不算）。
   *
   * 计**全部**直读点（含 `kernelEnv.ts` 这个唯一合法入口）：合法入口应恰好贡献 1。
   *
   * @param root 仓库根。
   * @returns 直读点数量。
   */
  public static envSitesOf(root: string): number {
    // 计**全部**直读点（含 kernelEnv.ts 这个唯一合法入口）：指标语义是「直读点总数」，
    // 合法入口应恰好贡献 1；排除它会得到 0，反而掩盖了「入口还在不在」。
    return ConvergenceCheck.astSitesOf(root, (source) => ProcessEnvSiteScanner.count(source));
  }
  /**
   * 以标识符 `runtime` 为根的 `runtime.config.*` 直读点（AST）。
   *
   * @param root 仓库根。
   * @returns 直读点数量。
   */
  public static bareReadsOf(root: string): number {
    return ConvergenceCheck.astSitesOf(root, (source) => RuntimeConfigReadScanner.count(source));
  }
  /**
   * 裸 `throw new Error(...)` 数量（AST；换行书写同样计入）。
   *
   * @param root 仓库根。
   * @returns 抛出点数量。
   */
  public static bareThrowsOf(root: string): number {
    return ConvergenceCheck.astSitesOf(root, (source) => BareThrowScanner.count(source));
  }
  /** verify 串联门禁数（含 `npm run` / `node <file>` / `npx` / `npm exec` 直连）。 */
  public static verifyGatesOf(root: string): number {
    return VerifyGates.gateCountOf(ConvergenceCheck.packageOf(root).scripts?.verify ?? '');
  }
  /** verify 的递归叶子检查数：沿 `npm run <script>` 与直连命令展开，防止把新检查藏进嵌套脚本。 */
  public static verifyChecksOf(root: string): number {
    return VerifyGates.checksOf(ConvergenceCheck.packageOf(root).scripts ?? {});
  }
  /** 读源码文本作断言的测试文件数（反硬编码 / lint 冒充测试的体量）。 */
  public static sourceTextTestsOf(root: string): number {
    return SourceTextTestScanner.count(root);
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
    for (const file of files) {
      // 2026-12-12 CR P3-4：机检生成的快照块不计入「活文档体积」——它由 `arch:update` 随代码
      // 重算（`arch:check` 保证一致），把它算进预算会让每次代码变更都被迫 `--force` 改文档预算。
      const text = readFileSync(file, 'utf8')
        .replace(/\r\n/g, '\n')
        .replace(/<!--\s*arch:report:start\s*-->[\s\S]*?<!--\s*arch:report:end\s*-->/gu, '');
      bytes += Buffer.byteLength(text);
    }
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
