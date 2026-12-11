/**
 * 工作台缺省关闭：`AttestKernel.create()` 作为库不应默认监听端口。
 * 需要 UI/服务端时显式 `workbench: true`（见 embedOneCall 契约）。
 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import { AutoApproval, MemoryStorage, MockModel, AttestKernel, PassthroughSandbox } from '../../src/index.ts';
test('缺省不启动工作台（opt-in）', async () => {
  const kernel = await AttestKernel.create({
    workspaceRoot: await mkdtemp(join(tmpdir(), 'attestkern-wb-off-')),
    model: new MockModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    receipts: false,
  });
  try {
    assert.equal(kernel.capabilities().workbench, undefined, '缺省不得监听端口');
  } finally {
    await kernel.close();
  }
});
