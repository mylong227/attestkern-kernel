#!/usr/bin/env node
/**
 * 问题拆分质量基准入口（R10/B1，2026-11-15）。
 *
 * 回答的问题：**计划拆得好不好**。做法（确定性、零模型、零凭据）：
 * 读 `scripts/eval/decomposition/` 的规格与 10 份计划夹具，用真实
 * `DecompositionBench.score` 打分，打印覆盖/冗余/依赖违规/总分表格；
 * `--out` 落 JSON 回执（含 schema 版本号与逐条证据）。
 *
 * 夹具自检（fail-closed）：好计划必须 score=1 且零违规；坏计划必须低于 1 分，
 * 且命中其声明判据（coverage / redundancy / order）。任一不符退出码 1。
 *
 * 用法：
 *   node scripts/eval/decompositionBench.ts
 *   node scripts/eval/decompositionBench.ts --out .tmp/decomposition-bench.json
 *
 * 依赖：优先加载 `dist/` 产物（`npm run build` 后）；无 dist 时回退到 `src/*.ts`
 * 源码导入（Node >= 22.18 的类型剥离），保证干净检出也能直接跑。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');
const FIXTURE_DIR = join(HERE, 'decomposition');
const SPEC_FILE = join(FIXTURE_DIR, 'spec.json');
const RECEIPT_SCHEMA = 'attestkern-decomposition-bench/v1';
const CRITERIA = ['coverage', 'redundancy', 'order'];

/** 表格列宽（固定宽度，回执与终端输出可逐行对照）。 */
const COLUMNS = { fixture: 26, kind: 6, metric: 11, result: 10 };

/** 入口 CLI（纯静态类）。 */
class DecompositionBenchCli {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('DecompositionBenchCli 是纯静态类，禁止实例化');
  }

  /**
   * 解析 CLI（未知参数即失败，避免拼错参数被静默忽略）。
   *
   * @param {readonly string[]} argv 参数（不含 node 与脚本路径）。
   * @returns {{outPath: string | undefined, planPath: string | undefined}} 选项。
   */
  static parseArgs(argv) {
    let outPath;
    /** 外部计划文件（可选）：给了就只评这一份，不跑夹具。 */
    let planPath;
    for (let index = 0; index < argv.length; index += 1) {
      const token = argv[index];
      if (token === '--plan') {
        const next = argv[index + 1];
        if (next === undefined || next.startsWith('--')) {
          throw new Error('--plan 需要一个 JSON 路径参数');
        }
        planPath = resolve(next);
        index += 1;
      } else if (token.startsWith('--plan=')) {
        const inline = token.slice('--plan='.length);
        if (inline.length === 0) throw new Error('--plan= 后需要路径');
        planPath = resolve(inline);
      } else if (token === '--out') {
        const next = argv[index + 1];
        if (next === undefined || next.startsWith('--')) {
          throw new Error('--out 需要一个路径参数');
        }
        outPath = resolve(next);
        index += 1;
      } else if (token.startsWith('--out=')) {
        const inline = token.slice('--out='.length);
        if (inline.length === 0) throw new Error('--out= 后需要路径');
        outPath = resolve(inline);
      } else {
        throw new Error(`未知参数：${token}`);
      }
    }
    return { outPath, planPath };
  }

  /**
   * 加载 `DecompositionBench`：优先 dist，缺失时回退到 TS 源码。
   *
   * @returns {Promise<{score: (plan: unknown, spec: unknown) => object}>} 评分器类。
   */
  static async loadBench() {
    const distPath = join(REPO_ROOT, 'dist', 'kernel', 'eval', 'decompositionBench.js');
    const sourcePath = join(REPO_ROOT, 'src', 'kernel', 'eval', 'decompositionBench.ts');
    const target = existsSync(distPath) ? distPath : sourcePath;
    if (!existsSync(target)) {
      throw new Error(`找不到评分器：${target}（先执行 npm run build）`);
    }
    if (target === sourcePath) {
      const [major, minor] = process.versions.node.split('.').map(Number);
      if (major < 22 || (major === 22 && (minor ?? 0) < 18)) {
        throw new Error(
          `无 dist 时回退源码导入需要 Node >= 22.18（当前 ${process.version}）；请先 npm run build`,
        );
      }
    }
    const module = await import(pathToFileURL(target).href);
    return module.DecompositionBench;
  }

  /**
   * 读取一份 JSON。
   *
   * @param {string} file 绝对路径。
   * @returns {object} 解析结果。
   */
  static loadJson(file) {
    return JSON.parse(readFileSync(file, 'utf8'));
  }

  /**
   * 加载规格与全部计划夹具（按文件名排序，顺序确定）。
   *
   * @returns {{spec: object, fixtures: object[]}} 规格与夹具。
   */
  static loadFixtures() {
    const files = readdirSync(FIXTURE_DIR)
      .filter((name) => name.endsWith('.json') && name !== 'spec.json')
      .sort();
    if (files.length === 0) throw new Error(`夹具目录为空：${FIXTURE_DIR}`);
    const fixtures = files.map((name) => DecompositionBenchCli.fixtureOf(join(FIXTURE_DIR, name)));
    return { spec: DecompositionBenchCli.loadJson(SPEC_FILE), fixtures };
  }

  /**
   * 读取并校验一份夹具的元数据（id/kind/criteria/plan）。
   *
   * @param {string} file 夹具绝对路径。
   * @returns {{file: string, id: string, kind: string, criteria: string[], plan: unknown}} 夹具。
   */
  static fixtureOf(file) {
    const raw = DecompositionBenchCli.loadJson(file);
    if (typeof raw.id !== 'string' || raw.id.length === 0) {
      throw new Error(`${file} 缺少字符串 id`);
    }
    if (raw.kind !== 'good' && raw.kind !== 'bad') {
      throw new Error(`${file} 的 kind 必须是 good/bad`);
    }
    const criteria = raw.kind === 'bad' ? raw.criteria : [];
    if (raw.kind === 'bad' && (!Array.isArray(criteria) || criteria.length === 0)) {
      throw new Error(`${file} 是坏计划，必须声明 criteria`);
    }
    for (const criterion of criteria) {
      if (!CRITERIA.includes(criterion)) {
        throw new Error(`${file} 的判据未知：${criterion}`);
      }
    }
    return { file, id: raw.id, kind: raw.kind, criteria, plan: raw.plan };
  }

  /**
   * 单份夹具判定。
   *
   * @param {object} bench 评分器类。
   * @param {unknown} spec 规格。
   * @param {object} fixture 夹具。
   * @returns {object} 表格行 + 回执明细。
   */
  static evaluate(bench, spec, fixture) {
    const verdict = bench.score(fixture.plan, spec);
    const { details } = verdict;
    const hit = new Set();
    if (details.missingKeys.length > 0) hit.add('coverage');
    if (details.excessStepIds.length > 0) hit.add('redundancy');
    if (verdict.orderViolations > 0) hit.add('order');
    const asExpected =
      fixture.kind === 'good'
        ? details.ok &&
          verdict.score === 1 &&
          verdict.coverage === 1 &&
          verdict.redundancy === 0 &&
          verdict.orderViolations === 0
        : details.ok &&
          verdict.score < 1 &&
          fixture.criteria.every((criterion) => hit.has(criterion));
    return {
      fixture: fixture.id,
      file: fixture.file.slice(REPO_ROOT.length + 1).replaceAll('\\', '/'),
      kind: fixture.kind,
      criteria: fixture.criteria,
      criteriaHit: [...hit],
      ok: details.ok,
      coverage: verdict.coverage,
      redundancy: verdict.redundancy,
      orderViolations: verdict.orderViolations,
      score: verdict.score,
      matched: asExpected,
      details: {
        issues: details.issues,
        coveredKeys: details.coveredKeys,
        missingKeys: details.missingKeys,
        excessStepIds: details.excessStepIds,
        orderViolationEdges: details.orderViolationEdges,
        unmetEdges: details.unmetEdges,
      },
    };
  }

  /**
   * 打印固定宽度表格。
   *
   * @param {readonly object[]} rows 判定行。
   * @returns {void}
   */
  static printTable(rows) {
    const line = (cells) =>
      [
        cells.fixture.padEnd(COLUMNS.fixture),
        cells.kind.padEnd(COLUMNS.kind),
        cells.coverage.padStart(COLUMNS.metric),
        cells.redundancy.padStart(COLUMNS.metric),
        cells.orderViolations.padStart(COLUMNS.metric),
        cells.score.padStart(COLUMNS.metric),
        cells.result.padEnd(COLUMNS.result),
      ].join('  ');
    console.log(
      line({
        fixture: 'fixture',
        kind: 'kind',
        coverage: 'coverage',
        redundancy: 'redundancy',
        orderViolations: 'order',
        score: 'score',
        result: 'result',
      }),
    );
    console.log(
      line({
        fixture: '-'.repeat(COLUMNS.fixture),
        kind: '-'.repeat(COLUMNS.kind),
        coverage: '-'.repeat(COLUMNS.metric),
        redundancy: '-'.repeat(COLUMNS.metric),
        orderViolations: '-'.repeat(COLUMNS.metric),
        score: '-'.repeat(COLUMNS.metric),
        result: '-'.repeat(COLUMNS.result),
      }),
    );
    for (const row of rows) {
      console.log(
        line({
          fixture: row.fixture,
          kind: row.kind,
          coverage: row.coverage.toFixed(3),
          redundancy: row.redundancy.toFixed(3),
          orderViolations: String(row.orderViolations),
          score: row.score.toFixed(3),
          result: row.matched ? 'OK' : 'MISMATCH',
        }),
      );
    }
  }

  /**
   * 跑全部夹具。
   *
   * @param {readonly string[]} argv 参数。
   * @returns {Promise<number>} 退出码（0 = 全部符合预期）。
   */
  static async main(argv) {
    const options = DecompositionBenchCli.parseArgs(argv);
    const bench = await DecompositionBenchCli.loadBench();
    if (options.planPath !== undefined) {
      const plan = DecompositionBenchCli.loadJson(options.planPath);
      const spec = DecompositionBenchCli.loadJson(SPEC_FILE);
      const verdict = bench.score(plan, spec);
      console.log(JSON.stringify({ schema: RECEIPT_SCHEMA, plan: options.planPath, verdict }, null, 2));
      return verdict.details.ok ? 0 : 2;
    }
    const { spec, fixtures } = DecompositionBenchCli.loadFixtures();
    const rows = fixtures.map((fixture) =>
      DecompositionBenchCli.evaluate(bench, spec, fixture),
    );
    DecompositionBenchCli.printTable(rows);
    const matched = rows.filter((row) => row.matched).length;
    const failures = rows.filter((row) => !row.matched).map((row) => row.fixture);
    console.log(`\n夹具符合预期：${String(matched)}/${String(rows.length)}`);
    if (failures.length > 0) {
      console.error(`不符合预期：${failures.join(', ')}`);
    }
    const receipt = {
      schema: RECEIPT_SCHEMA,
      meta: {
        fixtureCount: rows.length,
        goodCount: rows.filter((row) => row.kind === 'good').length,
        badCount: rows.filter((row) => row.kind === 'bad').length,
        spec,
      },
      results: rows,
      summary: { total: rows.length, matched, failed: failures },
    };
    if (options.outPath !== undefined) {
      mkdirSync(dirname(options.outPath), { recursive: true });
      writeFileSync(options.outPath, `${JSON.stringify(receipt, null, 2)}\n`);
      console.log(`JSON 已落盘：${options.outPath}`);
    }
    return failures.length === 0 ? 0 : 1;
  }
}

process.exit(await DecompositionBenchCli.main(process.argv.slice(2)));
