/**
 * F-11：执行证书的 Merkle 根必须能从**落盘事件**复现。
 *
 * 导出路径上 `certificate()` 读的是 `eventsOf`（完成回合 → storage.load，附件已外置），
 * 所以离线方拿存档重算必须与证书根逐字节一致；本判据钉住这一点，防止将来把
 * 证书改回「只绑内存态」。
 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import { AutoApproval, JsonlStorage, MockModel, AttestKernel, PassthroughSandbox } from '../../src/index.ts';
import { EventMerkle } from '../../src/receipts.ts';

test('证书 eventRoot 与落盘事件重算的 Merkle 根一致', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cert-root-'));
  const storage = new JsonlStorage(join(root, '.attestkern', 'sessions'));
  const kernel = await AttestKernel.create({
    workspaceRoot: root,
    model: new MockModel(),
    storage,
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    receipts: true,
  });
  try {
    const result = await kernel.runTask('执行一条命令');
    const signed = await kernel.certificate(result.sessionId);
    const stored = await storage.load(result.sessionId);
    const recomputed = EventMerkle.build(stored);
    assert.equal(signed.certificate.eventCount, stored.length);
    assert.equal(signed.certificate.eventRoot, recomputed.root, '证书根必须能由存档复现');
  } finally {
    await kernel.close();
  }
});
