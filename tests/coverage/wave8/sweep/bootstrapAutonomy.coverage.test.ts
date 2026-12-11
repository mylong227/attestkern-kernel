/**
 * wave8 / cov-ab 清扫 · 自治小件（临时目录 `attestkern-cov-ab-`）：
 *
 * - `WorkflowRunLog.read`：超过 8 MiB 的运行日志拒绝整读（避免病态文件 OOM）。
 *
 * 说明：`ModelShortcutResolver` 的「适配器未登记」分支在预设校验层即被拒（adapter 只能是
 * openai/anthropic/responses，三者均登记），该 throw 属真死代码，故不在此制造用例。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { WorkflowRunLog } from '../../../../src/kernel/autonomy/workflowRunLog.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-ab-misc-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('WorkflowRunLog.read：运行日志超过 8 MiB 拒绝整读', () => {
  const workspace = makeTempDir();
  const dir = join(workspace, '.attestkern', 'graph-runs');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'run1.jsonl');
  writeFileSync(file, '{"t":"run.start"}\n');
  truncateSync(file, 8 * 1024 * 1024 + 1);
  const log = new WorkflowRunLog(workspace);
  assert.throws(() => log.read('run1'), /运行日志过大/u);
});
