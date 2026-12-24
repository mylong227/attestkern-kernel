#!/usr/bin/env node
/** 真实变异门禁：临时副本应用变异并运行守卫测试，存活变异即失败。 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import type { JsonTestResults } from 'vitest/node';
import { MutationGate } from '../src/kernel/eval/statistics/mutationGate.ts';
import type { MutationSite } from '../src/contracts/ports/eval/mutationSite.ts';

/** 在隔离副本中执行真实变异测试。 */
class MutationRunner {
  private readonly copy: string;
  private readonly vitest: string;
  private readonly root: string;

  /** @param root 仓库根。 */
  public constructor(root: string) {
    this.root = realpathSync.native(root);
    // Vitest 在报告里给出真实路径；Windows 8.3 短路径与真实路径比较会让有效变异被误判为失败。
    this.copy = realpathSync.native(mkdtempSync(join(tmpdir(), 'attestkern-mutation-')));
    this.vitest = join(this.copy, 'node_modules', 'vitest', 'vitest.mjs');
  }

  /** @returns 全部变异均被杀死、且每个守卫测试被删时锚点判红时为 true。 */
  public run(): boolean {
    try {
      this.prepare();
      if (!this.baseline()) return false;
      // 不短路：一次跑完全部算子，存活项一次性可见，避免"修一个跑一个"的假收敛。
      const killed = MutationGate.SITES.map((site) => this.kill(site)).every((result) => result);
      return killed && this.guardDeletionProbe();
    } finally {
      rmSync(this.copy, { recursive: true, force: true });
    }
  }

  /**
   * 删测试证伪（方案 §168）：逐个删除守卫测试，确认静态锚点门禁判红。
   * 每个 unique guardTest 删一次——删掉后 MutationGate.check 的 testExists/caseCount 必然失败。
   */
  private guardDeletionProbe(): boolean {
    const guards = [...new Set(MutationGate.SITES.map((site) => site.guardTest))];
    let allRed = true;
    for (const guard of guards) {
      const testPath = join(this.copy, guard);
      const original = readFileSync(testPath, 'utf8');
      try {
        unlinkSync(testPath);
        const report = MutationGate.check(this.copy);
        const affected = report.sites.filter((site) => !site.ok);
        const expected = MutationGate.SITES.filter((site) => site.guardTest === guard);
        const red = !report.ok && affected.length === expected.length &&
          affected.every((site) => !site.testExists && expected.some((entry) => entry.invariant === site.invariant));
        console.log(`[guard-delete:${red ? 'RED' : 'FAIL'}] ${guard} broken=${String(affected.length)}`);
        allRed = allRed && red;
      } finally {
        writeFileSync(testPath, original, 'utf8');
      }
    }
    return allRed;
  }

  /** 复制当前工作树并复用 node_modules。 */
  private prepare(): void {
    cpSync(this.root, this.copy, {
      recursive: true,
      filter: (source) => this.copyable(source),
    });
    symlinkSync(join(this.root, 'node_modules'), join(this.copy, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  }

  /** 排除 VCS、依赖、构建产物和与本门禁无关的原生/性能目录。 */
  private copyable(source: string): boolean {
    const rel = relative(this.root, source).split('\\').join('/');
    return rel === '' || ![ '.git', 'node_modules', 'dist', '.tmp', 'coverage', 'native', 'rust' ]
      .some((excluded) => rel === excluded || rel.startsWith(`${excluded}/`));
  }

  /** 先证明未变异守卫测试通过，避免把夹具故障误判成“变异被杀死”。 */
  private baseline(): boolean {
    const result = spawnSync(process.execPath, [
      this.vitest, 'run', ...new Set(MutationGate.SITES.map((site) => site.guardTest)), '--reporter=dot',
    ], { cwd: this.copy, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
    if (result.status === 0) return true;
    console.error(`[mutation:BASELINE_FAIL] ${String(result.stderr || result.stdout || result.error?.message || '')}`.slice(0, 500));
    return false;
  }

  /** 只接受指定文件中实际运行的失败用例。进程错误、收集失败或超时不能证明守卫有效。 */
  private guardFailed(reportPath: string, guard: string): boolean {
    try {
      const report = JSON.parse(readFileSync(reportPath, 'utf8')) as JsonTestResults;
      const [suite] = report.testResults;
      if (!suite || report.testResults.length !== 1 || resolve(suite.name) !== join(this.copy, guard) ||
          suite.message || suite.status !== 'failed' || report.success) return false;
      const failed = suite.assertionResults.filter((item) => item.status === 'failed');
      return failed.length > 0 && failed.length === report.numFailedTests && failed.every(({ failureMessages }) =>
        failureMessages && failureMessages.length > 0 &&
        failureMessages.every((message) => !/timed out|ERR_MODULE_NOT_FOUND|Cannot find (?:module|package)/iu.test(message)));
    } catch {
      return false;
    }
  }

  /** 应用一次变异并确认定向守卫测试转红。 */
  private kill(site: MutationSite): boolean {
    const sourcePath = join(this.copy, site.source);
    const original = readFileSync(sourcePath, 'utf8');
    const mutated = MutationGate.apply(original, site);
    if (mutated === undefined) {
      console.error(`[mutation:ERROR] ${site.invariant} 变异目标不是唯一命中`);
      return false;
    }
    writeFileSync(sourcePath, mutated, 'utf8');
    try {
      const reportPath = join(this.copy, 'mutation-result.json');
      rmSync(reportPath, { force: true });
      const result = spawnSync(process.execPath, [
        this.vitest, 'run', site.guardTest, '--reporter=json', '--outputFile', reportPath,
      ], { cwd: this.copy, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
      const killed = result.error === undefined && result.status === 1 && this.guardFailed(reportPath, site.guardTest);
      console.log(`[mutation:${killed ? 'KILLED' : 'FAIL'}] ${site.invariant} status=${String(result.status)}`);
      if (!killed) {
        console.error(`${String(result.stderr || result.stdout || result.error?.message || '')}`.slice(0, 500));
      }
      return killed;
    } finally {
      writeFileSync(sourcePath, original, 'utf8');
    }
  }
}

const root = resolve(process.argv[2] ?? process.cwd());
const report = MutationGate.check(root);
for (const site of report.sites) {
  console.log(
    `[mutation:anchor:${site.ok ? 'OK' : 'FAIL'}] ${site.invariant} token=${String(site.tokenFound)} ` +
      `mutable=${String(site.mutationReady)} guard=${String(site.testExists)} cases=${String(site.caseCount)}`,
  );
}
if (!report.ok) {
  console.error('[mutation:gate] FAIL —— 静态锚点未就绪');
  process.exit(1);
}
const passed = new MutationRunner(root).run();
console.log(`[mutation:gate] ${passed ? 'OK' : 'FAIL'} —— ${String(MutationGate.SITES.length)} 个真实变异 + 删守卫测试证伪`);
process.exit(passed ? 0 : 1);
