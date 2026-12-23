/**
 * wave7 / cov-x：核心审计/回滚日志残余分支。
 *
 * 回滚日志用 `attestkern-cov-x-` 临时目录 + **无会话锁的存储桩**（覆盖锁分支两侧）；
 * 审计轨迹只验证「共形证据工具名不匹配即丢弃」的归因防线，不落盘审计包。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import type { ApprovalDecision } from '../../../../src/contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalPort } from '../../../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../../../src/contracts/ports/runtime/approval/approvalRequest.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { StoragePort } from '../../../../src/contracts/ports/memory/storage/storagePort.ts';
import type { StepAccountingDeps } from '../../../../src/kernel/core/stepTypes/stepAccountingDeps.ts';
import { AppendOnlyEventLog } from '../../../../src/kernel/core/appendOnlyEventLog.ts';
import { CheckpointRollbackJournal } from '../../../../src/kernel/adapters/storage/checkpointRollbackJournal.ts';
import { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import { ToolCallAuditTrail } from '../../../../src/kernel/core/loop/toolCallAuditTrail.ts';
import { CalibratedApprovalPort } from '../../../../src/kernel/core/loop/stepCalibratedApproval/calibratedApprovalPort.ts';
import { ToolRiskScorerPort } from '../../../../src/kernel/security/toolRiskScorerPort.ts';
import { ContextTaintEvaluator } from '../../../../src/kernel/security/contextTaintEvaluator.ts';
import { AutonomyCalibrator } from '../../../../src/kernel/security/autonomyCalibrator.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';

/** 可编程内层审批端口。 */
class StubApproval implements ApprovalPort {
  public readonly name = 'cov-x-stub-approval';
  public calls = 0;

  public constructor(private readonly answer: ApprovalDecision) {}

  public async decide(_request: ApprovalRequest): Promise<ApprovalDecision> {
    this.calls += 1;
    return this.answer;
  }
}

const eventOf = (id: string, seq: number, sessionId = 'sess-cov-x'): SessionEvent => ({
  id,
  seq,
  sessionId,
  timestamp: '2026-12-06T00:00:00Z',
  type: 'user',
  payload: { content: id },
});

/** 无会话锁能力的存储桩：覆盖 `withSessionLock === undefined` 分支。 */
const lockFreeStorage: StoragePort = {
  name: 'cov-x-lockfree',
  save: async (): Promise<void> => undefined,
  load: async (): Promise<readonly SessionEvent[]> => [],
};

test('CheckpointRollbackJournal：无会话锁也执行回滚；缺失的 before 文件按「删除」记录', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-x-journal-'));
  try {
    const journalPath = join(dir, 'rollback.json');
    const journal = new CheckpointRollbackJournal(journalPath, lockFreeStorage, undefined, dir);
    const files = { root: dir, entries: [{ relPath: 'absent.txt' }] } as never;
    await assert.rejects(
      journal.apply('sess-cov-x', [eventOf('e1', 1)], files),
      /回滚失败/u,
    );
    assert.equal(existsSync(journalPath), true, '恢复日志保留（可人工重试），不静默丢弃');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CheckpointRollbackJournal：恢复日志形状非法时拒绝恢复', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-x-journal-bad-'));
  try {
    const journalPath = join(dir, 'rollback.json');
    writeFileSync(
      journalPath,
      JSON.stringify({
        version: 1,
        sessionId: 'sess-cov-x',
        phase: 'bogus-phase',
        beforeEvents: [],
        afterEvents: [],
      }),
    );
    const journal = new CheckpointRollbackJournal(journalPath, lockFreeStorage, undefined, dir);
    await assert.rejects(journal.recover('sess-cov-x'), /无效的检查点恢复日志/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CheckpointRollbackJournal：日志不是合法 JSON 时如实抛出（不吞成「无日志」）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-x-journal-json-'));
  try {
    const journalPath = join(dir, 'rollback.json');
    writeFileSync(journalPath, '{broken');
    const journal = new CheckpointRollbackJournal(journalPath, lockFreeStorage, undefined, dir);
    await assert.rejects(journal.recover('sess-cov-x'), SyntaxError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ToolCallAuditTrail：共形证据的工具名不匹配时丢弃（不把 A 的放行归因给 B）', () => {
  const recorder = new SessionRecorder(
    new AppendOnlyEventLog(),
    new SilentEventPort(),
    'sess-cov-x',
  );
  const deps = {
    recorder,
    conformalEvidence: {
      takeEvidence: () => ({ toolName: 'actual_tool' }),
      discardSession: () => undefined,
    },
  } as unknown as StepAccountingDeps;
  const trail = new ToolCallAuditTrail(deps);
  assert.equal(trail.takeConformal('sess-cov-x', 'call-1', 'expected_tool'), undefined);
});

test('CalibratedApprovalPort：同一 callId 的证据未取走时不覆盖，退回内层审批', async () => {
  const inner = new StubApproval('deny');
  const port = new CalibratedApprovalPort(inner, {
    riskScorer: new ToolRiskScorerPort(), taint: new ContextTaintEvaluator(),
    calibrator: new AutonomyCalibrator(
      { READ_ONLY: { alpha: 0.05 }, STATE_MUTATING: { alpha: 0.02 }, PRIVILEGED_ACTUATE: { alpha: 0.01 } },
      40,
    ),
  });
  for (let index = 0; index < 40; index += 1) port.observe('READ_ONLY', 0.9, 0);
  const request: ApprovalRequest = {
    sessionId: 'sess-cov-x',
    callId: 'cov-x-dup',
    toolName: 'read_file',
    target: 'read_file',
    args: {},
  };
  assert.equal(await port.decide(request), 'allow', '低风险 + 校准充分 ⇒ 共形放行');
  assert.equal(await port.decide(request), 'deny', '同 callId 在途证据不覆盖 ⇒ 退回内层审批');
  assert.equal(inner.calls, 1);
});
