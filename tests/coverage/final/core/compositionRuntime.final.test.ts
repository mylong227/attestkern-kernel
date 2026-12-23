/**
 * 最终收口（composition 域）：`Runtime` 进化台账三元表达式的**真臂**。
 *
 * 既有用例只覆盖「台账 verify 抛错 / 判不合格」两条降级路径；真臂（verify 通过 ⇒
 * ledger 挂进 EvolutionKernel）在缺省临时目录下会因为台账目录不存在而走 catch，
 * 因此这里显式桩出 `verify().ok === true` 把真臂执行一次。
 *
 * 临时目录前缀 `attestkern-final-a-`，用例结束即清理。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';

import { AdapterCombinationGuard } from '../../../../src/embed.ts';
import { AutoApproval } from '../../../../src/kernel/adapters/approval/autoApproval.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { MockModel } from '../../../../src/kernel/adapters/model/mockModel.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { Runtime } from '../../../../src/kernel/composition/runtime.ts';
import { ConfigFactory } from '../../../../src/kernel/config/configFactory.ts';
import { EvolutionKernel } from '../../../../src/kernel/evolution/evolutionKernel.ts';
import { HashChainPromotionLedger } from '../../../../src/kernel/governance/hashChainPromotionLedger.ts';
import type { ResolvedConfig } from '../../../../src/contracts/ports/config/resolvedConfig.ts';

process.env.ATTESTKERN_REPO_MAP = '0';
process.env.ATTESTKERN_REVIEW = 'off';

test('Runtime：进化台账 verify 通过 ⇒ 三元真臂装配（Kernel 持有可用 ledger）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-final-a-runtime-'));
  const verify = vi.spyOn(HashChainPromotionLedger.prototype, 'verify').mockReturnValue({
    ok: true,
    count: 0,
  } as never);
  try {
    const built = ConfigFactory.build({
      workspaceRoot: root,
      maxSteps: 1,
      model: new MockModel(),
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools: {
        name: 'empty',
        list: () => [],
        execute: async (call) => ({ callId: call.id, ok: true }),
      },
    });
    const config = {
      ...built,
      evolutionRlvr: { enabled: true, kernel: true },
    } as ResolvedConfig;
    const runtime = await Runtime.createRuntime(config);
    try {
      assert.ok(verify.mock.calls.length > 0, '台账 verify 必须真的被调用');
      assert.ok(runtime.evolution instanceof EvolutionKernel);
    } finally {
      await runtime.dispose?.();
    }
  } finally {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  }
});
