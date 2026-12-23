/** 普通观测出口的 flush 失败只告警。必需回执失败的传播由 agentSessionResourceCleanup 覆盖。 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import { Agent } from '../../src/kernel/composition/agent.ts';
import { Runtime } from '../../src/kernel/composition/runtime.ts';
import { ConfigFactory } from '../../src/kernel/config/configFactory.ts';
import { MockModel } from '../../src/kernel/adapters/model/mockModel.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

process.env.ATTESTKERN_REPO_MAP = '0';

const WS_ROOT = await mkdtemp(join(tmpdir(), 'attestkern-flush-failsoft-'));

/** 观测出口：flush 恒失败（模拟旁路遥测故障），emit 照常。 */
class FailingFlushEventPort extends SilentEventPort {
  public emitted = 0;
  public flushCalls = 0;

  /**
   * @param _event 会话事件。
   * @returns 无返回值。
   */
  public override emit(_event: SessionEvent): void {
    this.emitted += 1;
  }

  /**
   * @returns 恒 reject 的 Promise（旁路持久化失败）。
   */
  public async flush(): Promise<void> {
    this.flushCalls += 1;
    throw new Error('receipt persist failed: disk full');
  }
}

test('flush 失败时 runTask 仍返回 AgentResult（观测旁路不得吃掉回合结果）', async () => {
  const events = new FailingFlushEventPort();
  const config = ConfigFactory.build({
    workspaceRoot: WS_ROOT,
    maxSteps: 4,
    model: new MockModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    events,
  });

  const result = await new Agent(await Runtime.createRuntime(config)).runTask('跑一轮看观测出口');

  assert.ok(events.flushCalls >= 1, '回合收尾必须调用过 flush（否则测不到失败路径）');
  assert.ok(events.emitted > 0, '回合事件仍应经观察出口广播');
  assert.ok(result.events.length > 0, '事件必须保留');
  assert.ok(
    result.finalText !== undefined && result.finalText !== '',
    'flush 失败不得把已完成的回合变成「无结果」',
  );
});
