import { mkdtempSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import * as kernel from '../../src/index.ts';
import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import type { ModelPort } from '../../src/contracts/ports/model/modelPort.ts';
import type { ModelRequest } from '../../src/contracts/ports/model/modelRequest.ts';
import type { ModelOutput } from '../../src/contracts/ports/model/modelOutput.ts';
import type { SandboxPort } from '../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';

test('actual coding runner can discover a hidden shell without restoring excluded tools', async () => {
  const { LongTaskRunCli } = await import(new URL('../../scripts/eval/longTasksRun.ts', import.meta.url).href);
  const root = mkdtempSync(join(tmpdir(), 'longtask-discovery-'));
  cpSync(fileURLToPath(new URL('../../scripts/eval/long-tasks/fixtures/markdown-toc', import.meta.url)), root, { recursive: true });
  const spec = (await import(new URL('../../scripts/eval/long-tasks/tasks/markdown-toc.json', import.meta.url).href, { with: { type: 'json' } })).default as { prompt: string; maxTokens: number };
  // 用例只关心工具发现与用量拆分，不校验超时行为：预算取宽（全量并发下 1s 会被 transform/collect 挤爆，
  // `requests[0]` 还没产生就已超时）。上限仍低于套件 30s 的 testTimeout。
  const RUN_TIMEOUT_MS = 15_000;
  const requests: string[][] = [];
  const searchReplies: string[] = [];
  const model: ModelPort = {
    name: 'offline-discovery-test',
    generate: async (request: ModelRequest): Promise<ModelOutput> => {
      requests.push(request.tools.map((tool) => tool.name));
      for (const message of request.messages) {
        if (message.role === 'tool') searchReplies.push(String(message.content));
      }
      if (requests.length === 1) return { toolCalls: [{ id: 'discover-shell', name: TOOL_NAMES.toolSearch, arguments: { query: 'shell bash execute node command web fetch network', limit: 100 } }], finishReason: 'tool_calls' };
      return { text: 'done', finishReason: 'stop' };
    },
  };
  // This unit only permits the read-only index lookup; all other actions fail closed.
  const sandboxActions: string[] = [];
  const sandbox: SandboxPort = { name: 'tool-discovery-unit', check: async (action) => {
    sandboxActions.push(action.target);
    return action.target === TOOL_NAMES.toolSearch ? { allowed: true } :
      { allowed: false, category: 'os', reason: 'Only the read-only tool index is permitted in this unit fixture' };
  } };
  const hostKernel = { ...kernel, ConfigFactory: { build: (options: Parameters<typeof kernel.ConfigFactory.build>[0]) => {
    return kernel.ConfigFactory.build({ ...options, sandbox });
  } } };
  const runner = LongTaskRunCli.agentRunner(hostKernel, model, 3, []);
  const unreported = await runner({ workspaceRoot: root, prompt: spec.prompt, maxTokens: spec.maxTokens, timeoutMs: RUN_TIMEOUT_MS });
  // 端点没回传用量：拆分全 0，且不带 cachedPromptTokens（缓存命中保持「未知」，不记成 0）。
  expect(unreported.usage).toStrictEqual({ promptTokens: 0, completionTokens: 0, totalTokens: 0 });
  expect(requests[0]).toContain(TOOL_NAMES.toolSearch);
  expect(requests[0]).not.toContain(TOOL_NAMES.shell);
  expect(requests.slice(1).some((names) => names.includes(TOOL_NAMES.shell)), JSON.stringify({ requests, searchReplies })).toBe(true);
  expect(searchReplies.some((reply) => reply.includes(TOOL_NAMES.shell))).toBe(true);
  expect(searchReplies.every((reply) => !reply.includes(TOOL_NAMES.webFetch))).toBe(true);
  expect(sandboxActions).toContain(TOOL_NAMES.toolSearch);
  expect(sandboxActions.every((target) => target === TOOL_NAMES.toolSearch)).toBe(true);
  expect(await sandbox.check({ kind: 'command', target: 'node index.js' })).toMatchObject({ allowed: false });

  let calls = 0;
  const failing: ModelPort = { name: 'paid-then-failed', generate: async () => {
    calls += 1;
    if (calls > 2) throw new Error('provider quota exhausted');
    // 两次上报逐项累加；第二次没回传缓存命中，累计值仍是第一次的 60（不会记成 0）。
    return { toolCalls: [{ id: 'lookup', name: TOOL_NAMES.toolSearch, arguments: { query: 'shell' } }],
      usage: calls === 1 ? { promptTokens: 100, completionTokens: 20, totalTokens: 120, cachedPromptTokens: 60 }
        : { promptTokens: 50, completionTokens: 10, totalTokens: 60 } };
  } };
  const failure = await LongTaskRunCli.agentRunner(hostKernel, failing, 3, [])({ workspaceRoot: root, prompt: spec.prompt, maxTokens: spec.maxTokens, timeoutMs: RUN_TIMEOUT_MS });
  expect(failure).toMatchObject({ exitCode: 1, timedOut: false, tokens: 180 });
  expect(failure.usage).toStrictEqual({ promptTokens: 150, completionTokens: 30, totalTokens: 180, cachedPromptTokens: 60 });
  expect(failure.transcript).toContain('provider quota exhausted');
});
