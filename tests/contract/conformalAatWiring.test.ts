/**
 * 契约判据：M47 共形证据在一次接入（AttestKernel.create）下真的进入 AAT。
 *
 * 场景：第一回合用「16 参数键的只读调用」喂一个 benign 校准单元（分数 0.2），
 * 第二回合用普通只读调用（分数 0.1）触发共形放行。断言：
 *  1. 审计链出现 `calibration_snapshot`，且先于带 `conformal` 的 decision；
 *  2. AAT 导出后 `ConformalAatVerifier` 可用包内单元重算阈值并通过；
 *  3. `exportAat` 同时跑结构复核与共形复核（fail-closed）。
 */
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import {
  AutoApproval,
  MemoryStorage,
  PassthroughSandbox,
  type ModelOutput,
  type ModelPort,
  type ModelRequest,
} from '../../src/index.ts';
import { AatExporter, ConformalAatVerifier, type AuditEventPayload } from '../../src/receipts.ts';
import { AdapterCombinationGuard, AttestKernel } from '../../src/embed.ts';

/** 先喂一个高广度只读单元，再发一次低分只读调用。 */
class WarmupThenRelaxModel implements ModelPort {
  public readonly name = 'scripted';
  private calls = 0;

  public async generate(_request: ModelRequest): Promise<ModelOutput> {
    this.calls += 1;
    if (this.calls === 1) {
      const args: Record<string, unknown> = { path: 'note.txt' };
      for (let index = 0; index < 15; index += 1) args[`k${String(index)}`] = index;
      return { toolCalls: [{ id: 'read-warm', name: 'read_file', arguments: args }] };
    }
    if (this.calls === 2) {
      return { toolCalls: [{ id: 'read-relax', name: 'read_file', arguments: { path: 'note.txt' } }] };
    }
    return { text: 'done' };
  }
}

test('m47-wiring：共形放行进入 AAT，导出包可离线重算', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-m47-'));
  await writeFile(join(root, 'note.txt'), 'note body\n', 'utf8');
  const kernel = await AttestKernel.create({
    workspaceRoot: root,
    model: new WarmupThenRelaxModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: false,
    receipts: false,
    maxSteps: 5,
    config: {
      auditRecords: true,
      auditPrincipal: 'user:test',
      calibratedAutonomy: {
        enabled: true,
        alpha: { readOnly: 0.5 },
        minCalibration: 1,
      },
    },
  });
  try {
    const result = await kernel.runTask('先读一次高广度文件，再读一次普通文件');
    const unitsIndex = result.events.findIndex((event) => event.type === 'calibration_units');
    const audits = result.events
      .filter((event) => event.type === 'audit')
      .map((event) => event.payload as AuditEventPayload);
    const snapshotIndex = audits.findIndex((payload) => payload.record.kind === 'calibration_snapshot');
    const decisionIndex = audits.findIndex(
      (payload) =>
        payload.record.kind === 'decision' && payload.record.conformal !== undefined,
    );
    assert.ok(unitsIndex >= 0, '应写 calibration_units sidecar 事件');
    assert.ok(snapshotIndex >= 0, '应写 calibration_snapshot 审计记录');
    assert.ok(decisionIndex > snapshotIndex, '快照必须先于共形决策');
    const unitsEvent = result.events[unitsIndex]!.payload as {
      mode: string;
      unitsByClass?: { READ_ONLY?: readonly unknown[] };
    };
    assert.equal(unitsEvent.mode, 'full');
    assert.equal(unitsEvent.unitsByClass?.READ_ONLY?.length, 1);
    const snapshot = audits[snapshotIndex]!.record;
    assert.equal(snapshot.kind, 'calibration_snapshot');
    if (snapshot.kind === 'calibration_snapshot') {
      assert.equal(snapshot.effectClass, 'READ_ONLY');
      assert.equal(snapshot.unitCount, 1);
      assert.equal(snapshot.alpha, 0.5);
    }
    const decision = audits[decisionIndex]!.record;
    assert.equal(decision.kind, 'decision');
    if (decision.kind === 'decision' && decision.conformal !== undefined) {
      assert.equal(decision.conformal.riskFeatures.argKeys, 1);
      assert.match(decision.conformal.riskModelDigest, /^[0-9a-f]{64}$/u);
    }

    const built = AatExporter.build(result.events, {
      agentId: 'urn:agent:test',
      agentVersion: '0.1.0',
      principal: 'user:test',
      trustLevel: 'L1',
    });
    const structural = AatExporter.verify(built.records, { requirePrincipal: true });
    assert.equal(structural.ok, true, JSON.stringify(structural.problems));
    const conformal = ConformalAatVerifier.verify(built.records);
    assert.equal(conformal.ok, true, JSON.stringify(conformal.problems));
    assert.equal(conformal.checkedDecisions, 1);
    assert.equal(conformal.snapshots, 1);

    const exported = await kernel.exportAat(result.sessionId, join(root, 'aat-export'));
    assert.equal(exported.verdict.ok, true);
    assert.ok(
      exported.records.some(
        (record) =>
          record.actionType === 'decision' && record.actionDetail['conformal'] !== undefined,
      ),
    );
    assert.equal(
      kernel.capabilities().securityPosture.calibratedAutonomy,
      'on',
    );
  } finally {
    await kernel.close();
  }
});
