#!/usr/bin/env node
/**
 * 官方 MCP conformance 实机运行器（P1-D，不伪造结果）。
 *
 * 默认行为：启动当前内核的真 MCP Streamable HTTP 端点 → 用官方
 * `@modelcontextprotocol/conformance` 精确运行 `2026-07-28` 冻结要求集 →
 * 读取所有真实 `checks.json` → 交给 `/eval` 的投影/基线守卫判定。
 *
 * 用法：
 *   node scripts/conformanceRun.ts [--url=http://127.0.0.1:PORT/mcp]
 *     [--baseline=defaults/conformance-baseline.json]
 *     [--output-dir=<dir>] [--timeout=<ms>] [--update-baseline]
 *
 * 退出码：0 = 基线与真实结果一致；1 = 未预期失败/预期失败已转通过/无结果；2 = 参数或文件错误。
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { ConformanceEvidence } from './conformanceEvidence.ts';
import { ConformanceHost } from './conformanceHost.ts';

import { AttestKernel } from '../dist/index.js';
import { ConformanceBaselineGuard, ConformanceProjection } from '../dist/eval.js';
import type {
  ConformanceBaseline,
  ConformanceCheck,
  ConformanceObservation,
  ConformanceReport,
} from '../dist/eval.js';
import { Shape } from '../dist/foundation/shape/shape.js';

/** 官方实机 conformance 运行与基线核对。 */
class OfficialConformanceRun {
  private static readonly REQUIREMENT_SET = '2026-07-28';
  private static readonly DEFAULT_BASELINE = join('defaults', 'conformance-baseline.json');
  private static readonly DEFAULT_TIMEOUT_MS = 30_000;
  private static readonly CHILD_TIMEOUT_MS = 10 * 60_000;
  private static readonly ROOT = resolve('node_modules', '@modelcontextprotocol', 'conformance');
  private static readonly CLI_PATH = join(OfficialConformanceRun.ROOT, 'dist', 'index.js');
  private static readonly REQUIREMENTS_PATH = join(OfficialConformanceRun.ROOT, 'requirements', '2026-07-28.yaml');
  private static readonly PACKAGE_PATH = join(OfficialConformanceRun.ROOT, 'package.json');
  private static readonly BASELINE_SHAPE = Shape.objectOf({
    requirementSet: Shape.isString,
    requirementsHash: Shape.matching(/^[a-f0-9]{64}$/u),
    expectedFailures: Shape.arrayOf(Shape.matching(/\S/u)),
    requiredChecks: Shape.recordOf(Shape.nonEmptyArrayOf(Shape.matching(/\S/u))),
    note: Shape.optional(Shape.isString),
  });

  private constructor() {}

  /** CLI 入口。 */
  public static async run(argv: readonly string[]): Promise<number> {
    const parsed = OfficialConformanceRun.parseArgs(argv);
    if (parsed === null) {
      OfficialConformanceRun.usage();
      return 2;
    }
    if (!existsSync(OfficialConformanceRun.CLI_PATH) ||
        !existsSync(OfficialConformanceRun.REQUIREMENTS_PATH)) {
      console.error('[conformance:run] FAIL 官方包未安装或版本不含 requirements/2026-07-28.yaml');
      return 2;
    }
    const outputRoot = parsed.outputDir ?? mkdtempSync(join(tmpdir(), 'attestkern-conformance-out-'));
    const ownsOutput = parsed.outputDir === undefined;
    const output = join(outputRoot, `run-${String(Date.now())}-${String(process.pid)}`);
    mkdirSync(output, { recursive: true });
    const workspace = parsed.url === undefined
      ? mkdtempSync(join(tmpdir(), 'attestkern-conformance-ws-'))
      : undefined;
    let kernel: Awaited<ReturnType<typeof AttestKernel.create>> | undefined;
    try {
      const evidence = new ConformanceEvidence();
      let url = parsed.url;
      if (url === undefined) {
        const host = new ConformanceHost();
        const tools = host.tools(() => kernel?.mcpServe);
        const samples = new Set(tools.map(tool => tool.definition.name));
        kernel = await AttestKernel.create({
          workspaceRoot: workspace,
          config: {
            extraTools: tools,
            approvals: {
              name: 'conformance-samples', permitsEverything: false,
              decide: async request => samples.has(request.toolName) ? 'allow' : 'deny',
            },
            sandbox: {
              name: 'conformance-in-memory-only',
              check: async action => action.kind === 'command' && action.toolInvocation && samples.has(action.target)
                ? { allowed: true }
                : { allowed: false, category: 'other', reason: 'Only in-memory conformance samples are enabled' },
            },
          },
          mcpServe: host.ports(),
          receipts: false,
          workbench: false,
        });
        url = kernel.mcpServe?.url;
        if (url === undefined) throw new Error('AttestKernel mcpServe 未发布 URL');
      }
      const capabilities = kernel ? await evidence.discover(url) : undefined;
      const child = await OfficialConformanceRun.execute(
        OfficialConformanceRun.cliArgs(url, output, parsed.timeoutMs),
      );
      if (child.status !== 0 && child.status !== 1) {
        console.error(`[conformance:run] FAIL 官方 CLI 异常退出（status=${String(child.status)}）`);
        if (child.stderr !== '') console.error(child.stderr.slice(-2000));
        return 2;
      }
      const { checks, requiredChecks } = OfficialConformanceRun.readChecks(output, evidence);
      const requirementsHash = createHash('sha256')
        .update(readFileSync(OfficialConformanceRun.REQUIREMENTS_PATH))
        .digest('hex');
      const observation = ConformanceProjection.project(
        checks, OfficialConformanceRun.REQUIREMENT_SET, requirementsHash,
      );
      const baselinePath = resolve(parsed.baseline);
      const previous = existsSync(baselinePath) ? OfficialConformanceRun.readBaseline(baselinePath) : undefined;
      if (!parsed.updateBaseline && previous === undefined) throw new Error('未找到冻结基线');
      const baseline = parsed.updateBaseline ? OfficialConformanceRun.baselineFrom(observation, requiredChecks) : previous!;
      if (previous?.requirementsHash === requirementsHash) {
        if (Object.keys(previous.requiredChecks!).length !== Object.keys(requiredChecks).length) {
          throw new Error('基线场景清单不完整');
        }
        for (const [name, ids] of Object.entries(previous.requiredChecks!)) {
          if (JSON.stringify(requiredChecks[name]) !== JSON.stringify(ids)) throw new Error(`场景计分项变化：${name}`);
        }
      }
      const report = ConformanceBaselineGuard.compare(baseline, observation);
      if (report.ok && !baseline.expectedFailures.length && child.status !== 0) {
        throw new Error('零差异基线要求官方 CLI 正常退出');
      }
      const serialized = parsed.updateBaseline ? JSON.stringify(baseline, null, 2) + '\n' : readFileSync(baselinePath, 'utf8');
      const record = evidence.report(observation, report, {
        runner: OfficialConformanceRun.PACKAGE_PATH, capabilities, timeoutMs: parsed.timeoutMs,
        baseline: serialized, cliStatus: child.status,
      });
      writeFileSync(join(output, 'evidence.json'), JSON.stringify(record, null, 2) + '\n', 'utf8');
      if (report.ok && parsed.updateBaseline) writeFileSync(baselinePath, serialized, 'utf8');
      OfficialConformanceRun.printReport(report, output, checks.length);
      return report.ok ? 0 : 1;
    } catch (error) {
      console.error(`[conformance:run] FAIL ${error instanceof Error ? error.message : String(error)}`);
      return 2;
    } finally {
      if (kernel !== undefined) await kernel.close().catch(() => undefined);
      if (workspace !== undefined) rmSync(workspace, { recursive: true, force: true });
      if (ownsOutput) rmSync(outputRoot, { recursive: true, force: true });
    }
  }

  /** 解析并校验 CLI 参数。 */
  private static parseArgs(argv: readonly string[]): {
    readonly url?: string | undefined;
    readonly baseline: string;
    readonly outputDir?: string | undefined;
    readonly timeoutMs: number;
    readonly updateBaseline: boolean;
  } | null {
    let url: string | undefined;
    let baseline = OfficialConformanceRun.DEFAULT_BASELINE;
    let outputDir: string | undefined;
    let timeoutMs = OfficialConformanceRun.DEFAULT_TIMEOUT_MS;
    let updateBaseline = false;
    for (const argument of argv) {
      if (argument === '--update-baseline') {
        updateBaseline = true;
      } else if (argument.startsWith('--url=')) {
        url = argument.slice('--url='.length);
        if (!URL.canParse(url)) return null;
      } else if (argument.startsWith('--baseline=')) {
        baseline = argument.slice('--baseline='.length);
        if (baseline === '') return null;
      } else if (argument.startsWith('--output-dir=')) {
        outputDir = resolve(argument.slice('--output-dir='.length));
        if (argument === '--output-dir=') return null;
      } else if (argument.startsWith('--timeout=')) {
        timeoutMs = Number(argument.slice('--timeout='.length));
        if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000) return null;
      } else {
        return null;
      }
    }
    if (url !== undefined && updateBaseline) return null;
    return {
      ...(url !== undefined ? { url } : {}),
      baseline,
      ...(outputDir !== undefined ? { outputDir } : {}),
      timeoutMs,
      updateBaseline,
    };
  }

  /** 生成官方 CLI 参数（始终锁定冻结要求集）。 */
  private static cliArgs(url: string, output: string, timeoutMs: number): readonly string[] {
    return [
      OfficialConformanceRun.CLI_PATH,
      'server',
      '--url', url,
      '--requirements', OfficialConformanceRun.REQUIREMENT_SET,
      '--output-dir', output,
      '--timeout', String(timeoutMs),
    ];
  }

  /** 异步执行官方 CLI（不能用 spawnSync：会阻塞同进程内嵌 MCP 服务端）。 */
  private static async execute(args: readonly string[]): Promise<{
    readonly status: number | null;
    readonly stdout: string;
    readonly stderr: string;
  }> {
    return new Promise((resolveResult) => {
      const child = spawn(process.execPath, args, {
        cwd: process.cwd(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        stderr = `${stderr}\n[conformance:run] 子进程超过总时限，已终止`;
        child.kill();
      }, OfficialConformanceRun.CHILD_TIMEOUT_MS);
      child.stdout.on('data', (chunk: Buffer) => {
        stdout = (stdout + chunk.toString('utf8')).slice(-20_000);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-20_000);
      });
      child.on('error', (error) => {
        clearTimeout(timer);
        resolveResult({ status: null, stdout, stderr: `${stderr}\n${error.message}` });
      });
      child.on('close', (status) => {
        clearTimeout(timer);
        resolveResult({ status, stdout, stderr });
      });
    });
  }

  /** 按冻结清单逐场景取证。只匹配完整的场景名，不把相同前缀的扩展场景计入。 */
  private static readChecks(directory: string, evidence: ConformanceEvidence): {
    checks: ConformanceCheck[]; requiredChecks: Record<string, string[]>;
  } {
    const parsed: unknown = parseYaml(readFileSync(OfficialConformanceRun.REQUIREMENTS_PATH, 'utf8'));
    if (!Shape.objectOf({ server: Shape.nonEmptyArrayOf(Shape.matching(/\S/u)) })(parsed)) {
      throw new TypeError('冻结要求集的 server 清单无效');
    }
    const checks: ConformanceCheck[] = [];
    const requiredChecks: Record<string, string[]> = {};
    const folders = readdirSync(directory);
    const valid = Shape.nonEmptyArrayOf(Shape.objectOf({ id: Shape.matching(/\S/u), status: Shape.isString }));
    for (const name of [...parsed.server].sort()) {
      const matches = folders.filter((dir) => dir.replace(/-\d{4}-\d\d-\d\dT[\d-]+Z$/u, '') === `server-${name}`);
      if (matches.length !== 1) throw new Error(`缺少或重复场景：${name}`);
      const entries: unknown = JSON.parse(readFileSync(join(directory, matches[0]!, 'checks.json'), 'utf8'));
      if (!valid(entries)) throw new TypeError(`场景检查记录无效：${name}`);
      const ids = entries.filter((c) => c.status !== 'INFO' && c.status !== 'SKIPPED').map((c) => c.id);
      if (!ids.length) throw new Error(`场景无计分项：${name}`);
      requiredChecks[name] = ids.sort();
      evidence.collect(name, entries);
      checks.push(...entries);
    }
    return { checks, requiredChecks };
  }

  /** 读取基线并做形状守卫。 */
  private static readBaseline(path: string): ConformanceBaseline {
    if (!existsSync(path)) {
      throw new Error(`基线不存在：${path}（先带 --update-baseline 运行并人工审阅差异）`);
    }
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!OfficialConformanceRun.BASELINE_SHAPE(parsed)) {
      throw new TypeError(`conformance 基线形状非法：${path}`);
    }
    const baseline = parsed as ConformanceBaseline;
    if (new Set(baseline.expectedFailures).size !== baseline.expectedFailures.length) {
      throw new TypeError(`conformance 基线 expectedFailures 含重复项：${path}`);
    }
    return baseline;
  }

  /** 从真实观察生成有序基线；任何失败/警告项都被显式登记。 */
  private static baselineFrom(observation: ConformanceObservation, requiredChecks: Record<string, string[]>): ConformanceBaseline {
    const packageJson = JSON.parse(readFileSync(OfficialConformanceRun.PACKAGE_PATH, 'utf8')) as { version?: unknown };
    const version = typeof packageJson.version === 'string' ? packageJson.version : 'unknown';
    return {
      requirementSet: observation.requirementSet,
      requirementsHash: observation.requirementsHash,
      expectedFailures: Object.entries(observation.results)
        .filter(([, passed]) => !passed)
        .map(([id]) => id)
        .sort(),
      requiredChecks,
      note: `官方 @modelcontextprotocol/conformance@${version} 实机基线，场景与计分项须完整，预期失败转通过须复核。`,
    };
  }

  /** 输出机读问题；成功时只给一行摘要。 */
  private static printReport(report: ConformanceReport, output: string, rawChecks: number): void {
    if (report.ok) {
      console.log(
        `[conformance:run] OK requirementSet=${OfficialConformanceRun.REQUIREMENT_SET} ` +
          `checks=${String(report.checks)} rawChecks=${String(rawChecks)} ` +
          `expectedFailuresConfirmed=${String(report.expectedFailuresConfirmed)} output=${output}`,
      );
      return;
    }
    console.error(
      `[conformance:run] FAIL requirementSet=${OfficialConformanceRun.REQUIREMENT_SET} ` +
        `checks=${String(report.checks)} output=${output}`,
    );
    for (const problem of report.problems) {
      console.error(`  - [${problem.code}] ${problem.check}: ${problem.detail}`);
    }
  }

  private static usage(): void {
    console.error(
      '用法：node scripts/conformanceRun.ts [--url=<url>] [--baseline=<json>] ' +
        '[--output-dir=<dir>] [--timeout=<ms>] [--update-baseline]',
    );
  }
}

process.exit(await OfficialConformanceRun.run(process.argv.slice(2)));
