/**
 * final 收口 · `src/kernel/adapters/decision/**`：JSONL 追加、UTC 按日分片、fail-open 三条路径。
 *
 * 只在 `attestkern-final-b-decision-` 临时目录里落盘；不触网络/子进程。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { FileDecisionTraceAdapter } from '../../../../src/kernel/adapters/decision/fileDecisionTraceAdapter.ts';
import type { DecisionTrace } from '../../../../src/contracts/ports/decision/decisionTrace/decisionTrace.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-final-b-decision-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const trace: DecisionTrace = {
  sessionId: 'sess-1',
  toolName: 'write_file',
  mode: 'shadow',
  noul: 0.5,
  available: true,
  testRan: true,
  testPassed: true,
  testExitCode: 0,
  at: 1_760_000_000_000,
};

test('FileDecisionTraceAdapter：追加一行 JSON 到 UTC 当日文件', () => {
  const workspace = makeTempDir();
  const adapter = new FileDecisionTraceAdapter(workspace);
  assert.equal(adapter.name, 'file-decision-trace');

  adapter.record(trace);
  adapter.record(trace);

  const traceDir = join(workspace, '.attestkern', 'decision-traces');
  const files = readdirSync(traceDir);
  assert.deepEqual(files, [`${new Date().toISOString().slice(0, 10)}.jsonl`]);
  const content = readFileSync(join(traceDir, files[0] ?? ''), 'utf8');
  assert.equal(content, `${JSON.stringify(trace)}\n${JSON.stringify(trace)}\n`);
});

test('FileDecisionTraceAdapter：目录不可建时 fail-open 静默吞掉', () => {
  const workspace = makeTempDir();
  const traceDir = join(workspace, '.attestkern', 'decision-traces');
  mkdirSync(join(workspace, '.attestkern'), { recursive: true });
  writeFileSync(traceDir, 'not-a-directory');
  const adapter = new FileDecisionTraceAdapter(workspace);
  assert.doesNotThrow(() => {
    adapter.record(trace);
  });
});

test('FileDecisionTraceAdapter：不可序列化样本跳过且不落盘', () => {
  const workspace = makeTempDir();
  const adapter = new FileDecisionTraceAdapter(workspace);
  const circular: Record<string, unknown> = {};
  circular['self'] = circular;
  assert.doesNotThrow(() => {
    adapter.record(circular as unknown as DecisionTrace);
  });
  assert.equal(existsSync(join(workspace, '.attestkern', 'decision-traces')), false, '序列化失败不建目录');
});
