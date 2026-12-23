import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { WorkflowRunner } from '../../src/kernel/composition/workflowRunner.ts';
import type { SubagentPortsShape } from '../../src/contracts/ports/subagent/subagentPortsShape.ts';
import type { AgentResult } from '../../src/contracts/ports/runtime/agent/agentResult.ts';

const ports = (workspaceRoot: string): SubagentPortsShape => ({ workspaceRoot, maxSteps: 2 } as SubagentPortsShape);
const outcome = (): AgentResult => ({ sessionId: 'host', finalText: 'done', steps: 1, events: [] });

test('host binding is retained across retries and rollback targets its workspace', async () => {
  const root = mkdtempSync(join(tmpdir(), 'workflow-binding-'));
  const bound = join(root, 'bound'); mkdirSync(bound);
  writeFileSync(join(root, 'out.txt'), 'parent'); writeFileSync(join(bound, 'out.txt'), 'original');
  let bindings = 0; let attempts = 0;
  const runner = new WorkflowRunner(ports(root), { bindStep: () => {
    bindings += 1;
    return { workspaceRoot: bound, execute: async () => { attempts += 1; writeFileSync(join(bound, 'out.txt'), 'changed'); throw new Error('retry'); } };
  } });
  const result = await runner.run({ name: 'rollback', steps: [{ id: 'a', prompt: 'a', writes: ['out.txt'], maxAttempts: 2, rollbackOnFailure: true }] });
  expect(result.ok).toBe(false); expect(bindings).toBe(1); expect(attempts).toBe(2);
  expect(readFileSync(join(bound, 'out.txt'), 'utf8')).toBe('original');
  expect(readFileSync(join(root, 'out.txt'), 'utf8')).toBe('parent');
});

test.each([false, true])('only disjoint host workspaces allow concurrent writers; nested=%s', async (nested) => {
  const root = mkdtempSync(join(tmpdir(), 'workflow-binding-'));
  const first = join(root, 'a'); const second = nested ? join(first, 'child') : join(root, 'b');
  mkdirSync(first); mkdirSync(second, { recursive: true });
  let active = 0; let peak = 0;
  const runner = new WorkflowRunner(ports(root), { maxConcurrency: 2, bindStep: (step) => ({
    workspaceRoot: step.id === 'a' ? first : second,
    execute: async () => { active += 1; peak = Math.max(peak, active); await new Promise((resolve) => setTimeout(resolve, 10)); active -= 1; return outcome(); },
  }) });
  const result = await runner.run({ name: 'parallel', steps: ['a', 'b'].map((id) => ({ id, prompt: id, tools: ['write_file'], writes: ['out.txt'] })) });
  expect(result.ok).toBe(true); expect(peak).toBe(nested ? 1 : 2);
});

test('host execution receives the workflow cancellation signal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'workflow-binding-'));
  const controller = new AbortController(); let received = false;
  const runner = new WorkflowRunner(ports(root), { signal: controller.signal, bindStep: () => ({
    workspaceRoot: root,
    execute: async (_prompt, signal) => new Promise<AgentResult>((_resolve, reject) => {
      signal.addEventListener('abort', () => { received = true; reject(new Error('canceled')); }, { once: true });
      controller.abort();
    }),
  }) });
  const result = await runner.run({ name: 'cancel', steps: [{ id: 'a', prompt: 'a' }] });
  expect(result.ok).toBe(false); expect(received).toBe(true);
});
