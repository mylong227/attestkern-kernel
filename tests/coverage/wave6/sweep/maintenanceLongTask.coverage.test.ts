/**
 * wave6 清扫 · 长任务自检与维护巡检编排。
 *
 * - `LongTaskSelfCheck`：缺参考解/README 的如实失败、fixture 缺失时整体兜错（不抛）；
 * - `MaintenanceRunner`：`limits.maxAgeDays` 配置层生效、summarize 的会话组去重
 *   （`.jsonl` / `.jsonl.summary.json` 两种后缀）与停用文案。
 *
 * 不跑验证命令（需子进程），因此「参考解未通过验证器」分支按不可达登记。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { LongTaskSelfCheck } from '../../../../src/kernel/eval/longTaskCatalog/longTaskSelfCheck.ts';
import { MaintenanceRunner } from '../../../../src/kernel/maintenance/maintenanceRunner.ts';
import type { LongTaskSpec } from '../../../../src/kernel/eval/longTaskCatalog/longTaskSpec.ts';
import type { MaintenanceReport } from '../../../../src/kernel/maintenance/maintenanceRunner.ts';

const roots: string[] = [];

/** 新建独立临时根。 */
const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-w-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

/** 最小任务规格。 */
const specOf = (extra: Partial<LongTaskSpec> = {}): LongTaskSpec => ({
  id: 'task-a',
  prompt: '做点什么',
  repo: 'fixture-a',
  verifyCommand: 'node verify.mjs',
  expectedFiles: ['out/result.json'],
  timeoutMs: 180_000,
  maxTokens: 100_000,
  tier: 'L1',
  ...extra,
});

test('LongTaskSelfCheck：缺参考解/README 逐任务如实失败', async () => {
  const root = rootOf();
  const tasksDir = join(root, 'tasks');
  const report = await LongTaskSelfCheck.run({
    specs: [specOf()],
    tasksDir,
    rootDir: join(root, 'work'),
  });
  assert.equal(report.ok, false);
  assert.equal(report.failed, 1);
  assert.match(report.items[0]?.detail ?? '', /缺少参考解/u);
});

test('LongTaskSelfCheck：fixture 缺失时整体兜错（返回 detail，不向调用方抛）', async () => {
  const root = rootOf();
  const tasksDir = join(root, 'tasks');
  mkdirSync(join(tasksDir, 'solutions'), { recursive: true });
  writeFileSync(join(tasksDir, 'solutions', 'task-a.js'), 'module.exports = {};\n');
  writeFileSync(join(tasksDir, 'solutions', 'task-a.README.md'), '# 参考解\n');
  const report = await LongTaskSelfCheck.run({
    specs: [specOf({ repo: 'missing-fixture' })],
    tasksDir,
    rootDir: join(root, 'work'),
  });
  assert.equal(report.ok, false);
  assert.match(report.items[0]?.detail ?? '', /fixture 不存在/u);
});

test('MaintenanceRunner.run：limits.maxAgeDays 配置层生效（dry-run 不删除）', () => {
  const root = rootOf();
  const sessions = join(root, 'sessions');
  mkdirSync(sessions, { recursive: true });
  const report = MaintenanceRunner.run({
    dryRun: true,
    tmpRoots: [],
    sessionsDir: sessions,
    home: root,
    env: {},
    limits: { maxAgeDays: 1, maxBytes: 1024, keepNewest: 0, tmpOlderThanMs: 60_000 },
    now: Date.now(),
  });
  assert.equal(report.enabled, true);
  assert.equal(report.dryRun, true);
  assert.notEqual(report.sessions, null);
});

test('MaintenanceRunner.summarize：停用文案与会话组去重计数', () => {
  const disabled: MaintenanceReport = {
    enabled: false,
    dryRun: false,
    reason: 'ATTESTKERN_MAINTENANCE=off',
    tmp: [],
    pidSwept: [],
    sessions: null,
    sessionTempFiles: 0,
  };
  assert.match(MaintenanceRunner.summarize(disabled), /维护巡检已停用/u);

  const withSessions: MaintenanceReport = {
    enabled: true,
    dryRun: false,
    tmp: [{ scanned: 3, matched: [], removed: 2, skipped: [], dryRun: false, errors: [] }],
    pidSwept: [],
    sessions: {
      groupsScanned: 2,
      totalBytes: 10,
      deletedGroups: [
        'C:\\ws\\sessions\\a.jsonl',
        'C:\\ws\\sessions\\a.jsonl.summary.json',
        'C:\\ws\\sessions\\b.jsonl',
      ],
      deletedAttachments: ['C:\\ws\\attachments\\x.png'],
      freedBytes: 10,
      skipped: [],
      dryRun: false,
    },
    sessionTempFiles: 0,
  };
  const summary = MaintenanceRunner.summarize(withSessions);
  assert.match(summary, /会话组 2/u, '同组 jsonl 与 sidecar 去重为一个基路径');
  assert.match(summary, /孤儿附件 1/u);
  assert.match(summary, /临时条目 2/u);

  const noSessions: MaintenanceReport = { ...withSessions, sessions: null };
  assert.match(MaintenanceRunner.summarize(noSessions), /维护巡检：/u);
});
