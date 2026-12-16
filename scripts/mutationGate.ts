#!/usr/bin/env node
/** 真实变异门禁：临时副本应用变异并运行守卫测试，存活变异即失败。 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { MutationGate } from '../src/kernel/eval/statistics/mutationGate.ts';
import type { MutationSite } from '../src/contracts/ports/eval/mutationSite.ts';

/** 在隔离副本中执行真实变异测试。 */
class MutationRunner {
  private readonly copy: string;
  private readonly vitest: string;
  private readonly root: string;

  /** @param root 仓库根。 */
  public constructor(root: string) {
    this.root = root;
    this.copy = mkdtempSync(join(tmpdir(), 'attestkern-mutation-'));
    this.vitest = join(this.copy, 'node_modules', 'vitest', 'vitest.mjs');
  }

  /** @returns 全部变异均被杀死时为 true。 */
  public run(): boolean {
    try {
      this.prepare();
      if (!this.baseline()) return false;
      return MutationGate.SITES.every((site) => this.kill(site));
    } finally {
      rmSync(this.copy, { recursive: true, force: true });
    }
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
      this.vitest, 'run', ...MutationGate.SITES.map((site) => site.guardTest), '--reporter=dot',
    ], { cwd: this.copy, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
    if (result.status === 0) return true;
    console.error(`[mutation:BASELINE_FAIL] ${String(result.stderr || result.stdout || result.error?.message || '')}`.slice(0, 500));
    return false;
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
      const result = spawnSync(process.execPath, [
        this.vitest, 'run', site.guardTest, '--reporter=dot',
      ], { cwd: this.copy, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
      const output = `${String(result.stdout ?? '')}\n${String(result.stderr ?? '')}`;
      const killed = result.status === 1 && /Test Files\s+\d+\s+failed/u.test(output);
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
console.log(`[mutation:gate] ${passed ? 'OK' : 'FAIL'} —— ${String(MutationGate.SITES.length)} 个真实变异`);
process.exit(passed ? 0 : 1);
