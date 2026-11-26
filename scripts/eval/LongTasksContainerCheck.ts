import { cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LongTaskAgentRunner } from '../../src/kernel/eval/longTaskAgentRunner.ts';
import { LongTaskCatalog } from '../../src/kernel/eval/longTaskCatalog/longTaskCatalog.ts';
import type { LongTaskRun } from '../../src/kernel/eval/longTaskCatalog/longTaskRun.ts';
import type { LongTaskSpec } from '../../src/kernel/eval/longTaskCatalog/longTaskSpec.ts';
import { LongTaskContainerVerifier } from './lib/LongTaskContainerVerifier.ts';

/** Exercises the real scorer with reference solutions, without a model or API key. */
export class LongTasksContainerCheck {
  public static async run(): Promise<number> {
    LongTasksContainerCheck.validatePlatform();
    console.log('[container-reference] host identity ' + String(process.getuid?.()) + ':' + String(process.getgid?.()));
    const tasksDir = LongTasksContainerCheck.tasksDirectory();
    const specs = LongTaskCatalog.load(tasksDir);
    let failed = 0;
    for (const spec of specs) failed += await LongTasksContainerCheck.checkOne(spec, tasksDir);
    LongTasksContainerCheck.reportSummary(specs.length, failed);
    return failed === 0 ? 0 : 1;
  }

  private static validatePlatform(): void {
    if (process.platform !== 'linux') throw new Error('容器评分自检需要 Linux 和 Docker/Podman');
  }

  private static tasksDirectory(): string {
    return resolve(fileURLToPath(new URL('../..', import.meta.url)), 'scripts', 'eval', 'long-tasks');
  }

  private static async checkOne(spec: LongTaskSpec, tasksDir: string): Promise<number> {
    const report = await LongTaskAgentRunner.run({
      specs: [spec], tasksDir, rootDir: tmpdir(), k: 1,
      verify: LongTaskContainerVerifier.run,
      agent: async (input) => {
        LongTasksContainerCheck.applySolution(tasksDir, spec.id, input.workspaceRoot);
        return { exitCode: 0, timedOut: false, tokens: 0, wallMs: 0, transcript: '' };
      },
    });
    const result = report.tasks[0]!.runs[0]!;
    LongTasksContainerCheck.reportResult(spec.id, result);
    return result.ok ? 0 : 1;
  }

  private static applySolution(tasksDir: string, id: string, workspaceRoot: string): void {
    cpSync(join(tasksDir, 'solutions', id + '.js'), join(workspaceRoot, 'src', 'index.js'));
    cpSync(join(tasksDir, 'solutions', id + '.README.md'), join(workspaceRoot, 'README.md'));
  }

  private static reportResult(id: string, result: LongTaskRun): void {
    console.log('[container-reference] ' + id + ': ' + (result.ok ? 'PASS' : 'FAIL'));
    if (!result.ok) console.error(result.transcript);
  }

  private static reportSummary(total: number, failed: number): void {
    console.log('[container-reference] ' + (total - failed) + '/' + total + ' passed');
  }
}

void LongTasksContainerCheck.run().then((code) => { process.exitCode = code; }).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
