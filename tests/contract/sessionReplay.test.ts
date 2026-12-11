/**
 * 契约测试：会话落盘回放（BOUNDARY「契约测试扩容」②）。
 *
 * 存储换 `JsonlStorage`（每会话一个 `.jsonl`，原子覆盖写）后，逐条断言——
 *  - 会话文件真实落盘（`<sessionId>.jsonl` 存在）；
 *  - 用**全新存储实例**（模拟重启）load，与首跑事件逐条一致（磁盘格式可往返）；
 *  - 新 Agent 经 `replay()` 取回全部历史，且回放不改写历史；
 *  - `resume()` 续跑后：历史是严格前缀、新事件追加在后、`seq` 延续严格递增。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import { Agent, AutoApproval, ConfigFactory, JsonlStorage, MockModel, PassthroughSandbox, Runtime, SilentEventPort } from '../../src/index.ts';
process.env.ATTESTKERN_REPO_MAP = '0';

test('会话落盘可跨实例回放并续跑', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-kernel-replay-'));
  const storageRoot = join(workspaceRoot, 'sessions');
  try {
    const buildAgent = async (storage: JsonlStorage): Promise<Agent> => {
      const config = ConfigFactory.build({
        workspaceRoot,
        maxSteps: 4,
        model: new MockModel(),
        storage,
        events: new SilentEventPort(),
        approvals: new AutoApproval(),
        sandbox: new PassthroughSandbox(),
        riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      });
      return await new Agent(await Runtime.createRuntime(config));
    };

    const storage = new JsonlStorage(storageRoot);
    const first = await (await buildAgent(storage)).runTask('用一句话介绍自己');

    const sessionFile = join(storageRoot, `${first.sessionId}.jsonl`);
    assert.ok(existsSync(sessionFile), 'JsonlStorage 应落盘 <sessionId>.jsonl');

    const before = await storage.load(first.sessionId);
    assert.ok(before.length >= 4, `落盘事件过少：${String(before.length)}`);
    assert.equal(before[0]?.type, 'session_meta');
    assert.equal(before[1]?.type, 'user');

    // 重启模拟：全新存储实例读同一目录，磁盘格式可往返。
    const revived = await new JsonlStorage(storageRoot).load(first.sessionId);
    assert.deepEqual(revived, before);

    // 新 Agent 回放：取回全部历史，且回放本身不改写历史。
    const second = await buildAgent(storage);
    const replayed = await second.replay(first.sessionId);
    assert.deepEqual(replayed, before);
    assert.deepEqual(await storage.load(first.sessionId), before, '回放不得改写落盘历史');

    // 续跑：历史是严格前缀，新事件追加在后。
    const resumed = await second.resume(first.sessionId, '再问一次');
    assert.equal(resumed.sessionId, first.sessionId, 'resume 应延续同一会话');
    const after = await storage.load(first.sessionId);
    assert.ok(after.length > before.length, 'resume 后应有新事件落盘');
    for (let i = 0; i < before.length; i++) {
      assert.deepEqual(after[i], before[i], `历史事件 ${String(i)} 被 resume 改写`);
    }

    // append-only 的可对账性：seq 全程严格递增。
    let lastSeq = -1;
    for (const event of after) {
      if (event.seq !== undefined) {
        assert.ok(event.seq > lastSeq, `seq 回退：${String(event.seq)} <= ${String(lastSeq)}`);
        lastSeq = event.seq;
      }
    }
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
