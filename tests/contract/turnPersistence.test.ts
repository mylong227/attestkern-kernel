/**
 * 契约测试：回合收尾的落盘覆盖「收尾后产生的事件」。
 *
 * 2026-12-12 CR P0-1：`TurnCloser` 曾在 append `turn_diff` 之前 flush+dispose 持久化器，
 * 于是写出文件的回合在 JsonlStorage/SqliteStorage（atomicAppend）上：
 *  1. `turn_diff` 事件永不落盘；
 *  2. 成功回合被报成 `persisted:false` + `persistenceError`（A2A 面据此判任务失败）。
 * 本用例钉住「写文件回合」这条此前完全没有覆盖的组合。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AttestKernel, AdapterCombinationGuard } from '../../src/embed.ts';
import {
  AutoApproval,
  JsonlStorage,
  PassthroughSandbox,
  type ModelOutput,
  type ModelPort,
  type ModelRequest,
} from '../../src/index.ts';

/** 先写一个文件、再收敛的脚本模型（走工具批 → turn_diff 必然产生差异）。 */
class WriteFileThenConverge implements ModelPort {
  public readonly name = 'scripted';
  private calls = 0;

  public async generate(_request: ModelRequest): Promise<ModelOutput> {
    this.calls += 1;
    if (this.calls === 1) {
      return {
        toolCalls: [
          { id: 'w1', name: 'write_file', arguments: { path: 'note.txt', content: 'hello' } },
        ],
      };
    }
    return { text: 'done: note.txt' };
  }
}

test('CR P0-1：写文件的回合在 atomicAppend 存储上必须 persisted:true 且 turn_diff 落盘', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-turn-persist-'));
  const storage = new JsonlStorage(join(root, 'sessions'));
  const kernel = await AttestKernel.create({
    workspaceRoot: root,
    storage,
    model: new WriteFileThenConverge(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: false,
    receipts: false,
  });
  try {
    const result = await kernel.runTask('写一个文件并汇报');
    assert.equal(result.persistenceError, undefined);
    assert.equal(result.persisted, true);
    assert.ok(
      result.events.some((event) => event.type === 'turn_diff'),
      '收尾必须产生 turn_diff 事件（有文件差异）',
    );
    const stored = await storage.load(result.sessionId);
    assert.equal(stored.length, result.events.length, '盘上事件数必须与结果面一致');
    assert.ok(
      stored.some((event) => event.type === 'turn_diff'),
      'turn_diff 必须在收尾落盘之后仍在盘上',
    );
  } finally {
    await kernel.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('模型异常时保留回合标识及终止事实，重新读取存储仍可见', async () => {
  const root = mkdtempSync(join(tmpdir(), 'failed-turn-'));
  const storage = new JsonlStorage(join(root, 'sessions'));
  const kernel = await AttestKernel.create({
    workspaceRoot: root, storage, workbench: false, receipts: false,
    model: { name: 'unavailable', generate: async () => { throw new Error('offline-fixture'); } },
  });
  try {
    await assert.rejects(kernel.runTask('启动', undefined, undefined, 'failed-turn'), /offline-fixture/u);
    const events = await new JsonlStorage(join(root, 'sessions')).load('failed-turn');
    const summaries = events.filter(event => event.type === 'turn_verification');
    assert.equal(summaries.length, 1);
    const facts = summaries[0]!.payload;
    assert.ok(facts && typeof facts === 'object' && 'turnId' in facts && 'phase' in facts);
    assert.equal(facts.phase, 'exception');
    assert.ok(typeof facts.turnId === 'string' && facts.turnId.length > 0);
  } finally {
    await kernel.close();
    rmSync(root, { recursive: true, force: true });
  }
});
