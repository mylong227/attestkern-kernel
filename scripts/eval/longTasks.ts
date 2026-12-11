#!/usr/bin/env node
/**
 * 长任务评测执行入口（M22 从原项目迁回；原 runner 未随档幸存，本文件按
 * `LongTaskRunPlan` 的语义重建——dry-run / self-check / 计划三模式）。
 *
 * 诚实边界：**完整跑分自动化暂缺**——原 runner 调用的 `attestkern` CLI 不在本仓
 * （应用层），本入口在缺 CLI 时退化为「逐任务打印确切执行命令 + skip 理由」，
 * 由评测者带到有 CLI 的环境执行；绝不 mock 冒充真实跑分。
 *
 * 用法（先 `npm run build`）：
 *   node scripts/eval/longTasks.ts --dry-run                  # 只打印计划
 *   node scripts/eval/longTasks.ts --self-check               # 参考解过验证器（不调模型、零凭据）
 *   node scripts/eval/longTasks.ts                            # 打印逐任务执行命令 + skip 判定
 *   通用旗标：--tasks <dir> --only <id,id> --k <n> --model <name> --timeout-scale <x>
 *
 * 任务目录布局（`scripts/eval/long-tasks/`，20 个合成 fixture 待重建）：
 *   tasks/<id>.json  任务定义（id/prompt/repo/verifyCommand/expectedFiles/timeoutMs/maxTokens）
 *   fixtures/<repo>/ 合成仓库
 *   verifiers/<id>.mjs  机械验收器；solutions/<id>.js + <id>.README.md  参考解
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { LongTaskCatalog } from '../../dist/kernel/eval/longTaskCatalog/longTaskCatalog.js';
import { LongTaskRunPlan } from '../../dist/kernel/eval/longTaskCatalog/longTaskRunPlan.js';
import { LongTaskSelfCheck } from '../../dist/kernel/eval/longTaskCatalog/longTaskSelfCheck.js';

const main = async () => {
  const argv = process.argv.slice(2);
  const options = LongTaskRunPlan.parseArgs(argv, {
    tasksDir: join('scripts', 'eval', 'long-tasks'),
  });
  let specs;
  try {
    specs = LongTaskCatalog.filter(LongTaskCatalog.load(options.tasksDir), options.only);
  } catch (error) {
    // M23：目录缺失从「裸抛错」改为可行动指引——任务目录/fixture 未随档幸存，重建待办在案。
    process.stderr.write(
      [
        `长任务评测不可用：${error instanceof Error ? error.message : String(error)}`,
        `可行动出口：在 ${join('scripts', 'eval', 'long-tasks')} 下重建`,
        '  tasks/<id>.json      任务定义（id/prompt/repo/verifyCommand/expectedFiles/timeoutMs/maxTokens）',
        '  fixtures/<repo>/     合成仓库；verifiers/<id>.mjs 机械验收器；solutions/<id>.js 参考解',
        '（M22 迁回时 20 个合成 fixture 未随档幸存，重建已列 ROADMAP 遗留）',
        '',
      ].join('\n'),
    );
    process.exitCode = 1;
    return;
  }

  if (options.dryRun) {
    process.stdout.write(`${JSON.stringify(LongTaskRunPlan.dryRunReport(options, specs), null, 2)}\n`);
    return;
  }

  if (options.selfCheck) {
    // 沙箱放系统临时目录：避免落在仓库内被根 package.json 的 "type":"module" 波及成 ESM。
    const rootDir = mkdtempSync(join(tmpdir(), 'long-tasks-selfcheck-'));
    const report = await LongTaskSelfCheck.run({
      specs,
      tasksDir: options.tasksDir,
      rootDir,
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    rmSync(rootDir, { recursive: true, force: true });
    if (!report.ok) process.exitCode = 1;
    return;
  }

  const skip = LongTaskRunPlan.skipReason();
  const lines = [
    `任务 ${String(specs.length)} 项 · k=${String(options.k)} · model=${options.model ?? '(CLI 缺省)'} · timeoutScale=${String(options.timeoutScale)}`,
    skip === undefined ? '凭据在位；但本仓无 attestkern CLI——完整跑分请在应用仓执行以下命令：' : `skip：${skip}`,
    '',
  ];
  for (const spec of specs) {
    for (let runIndex = 0; runIndex < options.k; runIndex += 1) {
      lines.push(
        `# ${spec.id} run${String(runIndex + 1)}：`,
        `  ATTESTKERN_LONG_HORIZON=1 attestkern exec --model ${options.model ?? '<model>'} \\`,
        `    --turn-token-budget ${String(spec.maxTokens)} \\`,
        `    --session-dir <dir> "$(cat scripts/eval/long-tasks/tasks/${spec.id}.json | node -e 'process.stdout.write(JSON.parse(require(\'node:fs\').readFileSync(0,\'utf8\')).prompt)')"`,
      );
    }
    lines.push(`  验收：cd <隔离仓> && ${spec.verifyCommand}`, '');
  }
  process.stdout.write(`${lines.join('\n')}\n`);
};

const invokedDirectly = process.argv[1] !== undefined && existsSync(process.argv[1]);
if (invokedDirectly) {
  await main();
}
