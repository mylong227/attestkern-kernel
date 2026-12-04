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

test('actual coding runner can discover a hidden shell without restoring excluded tools', async () => {
  const { LongTaskRunCli } = await import(new URL('../../scripts/eval/longTasksRun.ts', import.meta.url).href);
  const root = mkdtempSync(join(tmpdir(), 'longtask-discovery-'));
  cpSync(fileURLToPath(new URL('../../scripts/eval/long-tasks/fixtures/markdown-toc', import.meta.url)), root, { recursive: true });
  const spec = (await import(new URL('../../scripts/eval/long-tasks/tasks/markdown-toc.json', import.meta.url).href, { with: { type: 'json' } })).default as { prompt: string; maxTokens: number };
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
  // This unit checks discovery only; no command executes. Real container checks run in CI.
  const hostKernel = { ...kernel, ConfigFactory: { build: (options: Parameters<typeof kernel.ConfigFactory.build>[0]) => {
    const { sandbox: _containerSandbox, ...hostOptions } = options;
    return kernel.ConfigFactory.build(hostOptions);
  } } };
  const runner = LongTaskRunCli.agentRunner(hostKernel, model, 3, []);
  await runner({ workspaceRoot: root, prompt: spec.prompt, maxTokens: spec.maxTokens, timeoutMs: 1000 });
  expect(requests[0]).toContain(TOOL_NAMES.toolSearch);
  expect(requests[0]).not.toContain(TOOL_NAMES.shell);
  expect(requests.slice(1).some((names) => names.includes(TOOL_NAMES.shell)), JSON.stringify({ requests, searchReplies })).toBe(true);
  expect(searchReplies.some((reply) => reply.includes(TOOL_NAMES.shell))).toBe(true);
  expect(searchReplies.every((reply) => !reply.includes(TOOL_NAMES.webFetch))).toBe(true);
});
