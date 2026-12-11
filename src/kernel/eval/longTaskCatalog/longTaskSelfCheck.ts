import { cpSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { ErrorMessage } from "../../util/errorMessage.ts";
import { LongTaskSandbox } from "../longTaskCatalog/longTaskSandbox.ts";
import type { LongTaskSelfCheckItem } from "../longTaskCatalog/longTaskSelfCheckItem.ts";
import type { LongTaskSelfCheckReport } from "../longTaskCatalog/longTaskSelfCheckReport.ts";
import type { LongTaskSpec } from "../longTaskCatalog/longTaskSpec.ts";
import { LongTaskVerify } from "./longTaskVerify.ts";

export class LongTaskSelfCheck {
  /** Copy either reference-solution layout into the prepared task workspace. */
  public static applySolution(tasksDir: string, id: string, workspaceRoot: string): void {
    const directory = join(tasksDir, 'solutions', id);
    const multiFile = existsSync(directory) && statSync(directory).isDirectory();
    cpSync(multiFile ? directory : join(tasksDir, 'solutions', `${id}.js`),
      multiFile ? workspaceRoot : join(workspaceRoot, 'src', 'index.js'), { recursive: true });
    cpSync(join(tasksDir, 'solutions', `${id}.README.md`), join(workspaceRoot, 'README.md'));
  }

  /**
   * 跑全部任务的自检。
   * @param deps 任务、任务目录与临时父目录。
   * @returns 自检报告（逐任务 ok/detail）。
   */
  public static async run(deps: {
    readonly specs: readonly LongTaskSpec[];
    readonly tasksDir: string;
    readonly rootDir: string;
  }): Promise<LongTaskSelfCheckReport> {
    const items: LongTaskSelfCheckItem[] = [];
    for (const spec of deps.specs) {
      items.push(await LongTaskSelfCheck.checkOne(spec, deps.tasksDir, deps.rootDir));
    }
    return {
      ok: items.every((item) => item.ok),
      passed: items.filter((item) => item.ok).length,
      failed: items.filter((item) => !item.ok).length,
      items,
    };
  }

  /**
   * 单任务自检：复制 fixture → 覆盖参考解 → 覆盖验证器 → 跑 verifyCommand。
   * @param spec 任务。
   * @param tasksDir 任务目录。
   * @param rootDir 临时父目录。
   * @returns 自检结果。
   */
  private static async checkOne(
    spec: LongTaskSpec,
    tasksDir: string,
    rootDir: string,
  ): Promise<LongTaskSelfCheckItem> {
    // 参考解两种形态（R5 多文件任务）：`solutions/<id>.js`（单文件 → 覆盖 src/index.js）
    // 或 `solutions/<id>/` 目录（整体覆盖沙箱根，内容相对沙箱根摆放，可含多个新文件）。
    const solutionFile = join(tasksDir, 'solutions', `${spec.id}.js`);
    const solutionDir = join(tasksDir, 'solutions', spec.id);
    const readme = join(tasksDir, 'solutions', `${spec.id}.README.md`);
    const hasDirSolution = existsSync(solutionDir) && statSync(solutionDir).isDirectory();
    if ((!existsSync(solutionFile) && !hasDirSolution) || !existsSync(readme)) {
      return { id: spec.id, ok: false, detail: `缺少参考解/参考 README（无法自检）` };
    }
    try {
      const sandbox = LongTaskSandbox.materialize({
        spec,
        fixturesRoot: join(tasksDir, 'fixtures'),
        rootDir,
        // 自检只验证参考解/验收器，不需要 git；受限环境（禁用 spawn）下也能跑。
        initGit: false,
      });
      LongTaskSelfCheck.applySolution(tasksDir, spec.id, sandbox.dir);
      cpSync(join(tasksDir, 'verifiers', `${spec.id}.mjs`), join(sandbox.dir, 'verify.mjs'));
      const verify = await LongTaskVerify.run(spec, sandbox.dir);
      if (!verify.ok) {
        return {
          id: spec.id,
          ok: false,
          detail: `参考解未通过验证器（exit=${String(verify.exitCode)}）：${String(verify.output.slice(-400))}`,
        };
      }
      const missing = spec.expectedFiles.filter((file) => !existsSync(join(sandbox.dir, file)));
      return {
        id: spec.id,
        ok: missing.length === 0,
        detail: missing.length === 0 ? 'ok' : `缺少文件：${String(missing.join(', '))}`,
      };
    } catch (error) {
      return {
        id: spec.id,
        ok: false,
        detail: ErrorMessage.of(error),
      };
    }
  }
}
