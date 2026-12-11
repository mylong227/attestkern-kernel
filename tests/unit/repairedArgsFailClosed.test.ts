/**
 * 参数被自动修复后的 fail-closed：写类工具不得按「正常调用」执行（半截写入比空参数更隐蔽）。
 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import { Agent, AutoApproval, ConfigFactory, PassthroughSandbox, Runtime } from '../../src/index.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import type { ModelOutput, ModelPort, ModelRequest } from '../../src/contracts/ports/model/model.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';

process.env.ATTESTKERN_REPO_MAP = '0';

const WS_ROOT = await mkdtemp(join(tmpdir(), 'attestkern-repaired-'));

test('repaired 的写类调用在门禁前被拒，只读调用仍可执行', async () => {
  let executed = 0;
  let modelCalls = 0;
  const model: ModelPort = {
    name: 'repaired-probe',
    generate: async (_request: ModelRequest): Promise<ModelOutput> => {
      modelCalls += 1;
      if (modelCalls === 1) {
        return {
          toolCalls: [
            { id: 'c1', name: 'write_file', arguments: { path: 'a.txt', content: 'half' }, repaired: true },
          ],
          finishReason: 'tool_calls',
        };
      }
      return { text: 'done', finishReason: 'stop' };
    },
  };
  const tools: ToolPort = {
    name: 'recording',
    list: () => [
      { name: 'write_file', description: 'write', parameters: { type: 'object', properties: {} } },
    ],
    execute: async (call) => {
      executed += 1;
      return { callId: call.id, ok: true, output: 'written' };
    },
  };
  const config = ConfigFactory.build({
    workspaceRoot: WS_ROOT,
    maxSteps: 4,
    model,
    storage: new MemoryStorage(),
    tools,
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    events: new SilentEventPort(),
  });
  const result = await new Agent(await Runtime.createRuntime(config)).runTask('do it');
  assert.equal(executed, 0, 'repaired 的写类调用不得执行');
  assert.equal(result.finalText, 'done', '模型必须看到拒绝并继续');
  assert.ok(
    result.events.some((event) => JSON.stringify(event).includes('自动修复')),
    '拒绝必须落成配对的失败 tool_result（含机读文案）',
  );
});
