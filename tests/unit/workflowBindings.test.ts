import assert from 'node:assert/strict';
import { WorkflowWrites } from '../fixtures/workflowWrites.ts';
import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { test } from 'vitest';
import { WorkflowRunner } from '../../src/kernel/composition/workflowRunner.ts';
import type { SubagentPortsShape } from '../../src/contracts/ports/subagent/subagentPortsShape.ts';

test('host-bound writing steps run concurrently only in distinct real workspaces; dependencies consume completed output', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-bind-'));
  const paths = new Map<string, string>();
  for (const id of ['a', 'b', 'c']) { const path = join(root, id); await mkdir(path); paths.set(id, path); }
  let active = 0;
  let peak = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const bound = new Map<string, number>();
  const runner = new WorkflowRunner({ workspaceRoot: root } as SubagentPortsShape, {
    bindStep: (step) => {
      bound.set(step.id, (bound.get(step.id) ?? 0) + 1);
      return { workspaceRoot: paths.get(step.id)!, execute: async (prompt) => {
        active++; peak = Math.max(peak, active);
        if (step.id !== 'c') { if (active === 2) release(); await gate; }
        else assert.ok(prompt.includes('a-output'));
        await writeFile(join(paths.get(step.id)!, 'result.txt'), step.id);
        active--;
        return { persisted: true, sessionId: step.id, finalText: step.id + '-output', steps: 1, events: [] };
      } };
    },
  });
  const result = await runner.run({ name: 'bound', steps: [
    { id: 'a', prompt: 'write a' }, { id: 'b', prompt: 'write b' }, { id: 'c', prompt: 'write c', dependsOn: ['a', 'b'] },
  ] });
  assert.equal(result.ok, true);
  assert.equal(peak, 2);
  assert.deepEqual([...bound.values()], [1, 1, 1]);
  assert.equal(await readFile(join(paths.get('c')!, 'result.txt'), 'utf8'), 'c');
});

test('shared host-bound workspaces retain conservative serialization', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-shared-'));
  let active = 0;
  let peak = 0;
  const runner = new WorkflowRunner({ workspaceRoot: root } as SubagentPortsShape, {
    bindStep: (step) => ({ workspaceRoot: root, execute: async () => {
      active++; peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5)); active--;
      return { persisted: true, sessionId: step.id, steps: 1, events: [] };
    } }),
  });
  assert.equal((await runner.run({ name: 'shared', steps: [{ id: 'a', prompt: 'a' }, { id: 'b', prompt: 'b' }] })).ok, true);
  assert.equal(peak, 1);
});

test('rollback snapshots belong to the bound workspace and do not touch the parent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-rollback-'));
  const child = join(root, 'child'); await mkdir(child);
  await writeFile(join(root, 'value.txt'), 'parent');
  await writeFile(join(child, 'value.txt'), 'before');
  const runner = new WorkflowRunner({ workspaceRoot: root } as SubagentPortsShape, {
    bindStep: () => ({ workspaceRoot: child, execute: async (_prompt, _signal, _key, recordWrite) => {
      await writeFile(join(child, 'value.txt'), 'after');
      recordWrite?.(WorkflowWrites.effect('value.txt', 'before', 'after'));
      throw new AttestError(ErrorCode.CONFLICT, 'failed');
    } }),
  });
  const result = await runner.run({ name: 'rollback', steps: [{ id: 'a', prompt: 'a', writes: ['value.txt'], rollbackOnFailure: true }] });
  assert.equal(result.ok, false);
  assert.equal(await readFile(join(child, 'value.txt'), 'utf8'), 'before');
  assert.equal(await readFile(join(root, 'value.txt'), 'utf8'), 'parent');
});


test('bound steps receive parent cancellation and do not dispatch their dependents', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-cancel-'));
  const parent = new AbortController(); let canceled = false; const entered: string[] = [];
  const runner = new WorkflowRunner({ workspaceRoot: root } as SubagentPortsShape, { signal: parent.signal,
    bindStep: (step) => ({ workspaceRoot: root, execute: async (_prompt, signal) => {
      entered.push(step.id);
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => { canceled = true; reject(new Error('owned operation canceled')); }, { once: true });
        parent.abort('user');
      });
    } }),
  });
  const result = await runner.run({ name: 'cancel', steps: [{ id: 'a', prompt: 'a' }, { id: 'b', prompt: 'b', dependsOn: ['a'] }] });
  assert.equal(result.ok, false); assert.equal(canceled, true); assert.deepEqual(entered, ['a']);
});

test('bound step timeout aborts the owned operation and is recorded as failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-timeout-')); let canceled = false;
  const runner = new WorkflowRunner({ workspaceRoot: root } as SubagentPortsShape, {
    bindStep: () => ({ workspaceRoot: root, execute: async (_prompt, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { canceled = true; reject(new Error('owned operation canceled')); }, { once: true });
    }) }),
  });
  const result = await runner.run({ name: 'timeout', steps: [{ id: 'a', prompt: 'a', timeoutMs: 10 }] });
  assert.equal(result.ok, false); assert.equal(canceled, true); assert.match(result.steps[0]!.error!, /超时/);
});


test('a filesystem root and its descendant are overlapping workspaces', async () => {
  const child = await mkdtemp(join(tmpdir(), 'workflow-root-')); const root = parse(child).root;
  let active = 0; let peak = 0;
  const runner = new WorkflowRunner({ workspaceRoot: child } as SubagentPortsShape, {
    bindStep: (step) => ({ workspaceRoot: step.id === 'root' ? root : child, execute: async () => {
      active++; peak = Math.max(peak, active); await new Promise((done) => setTimeout(done, 5)); active--;
      return { persisted: true, sessionId: step.id, steps: 0, events: [] };
    } }),
  });
  assert.equal((await runner.run({ name: 'root overlap', steps: [{ id: 'root', prompt: 'root' }, { id: 'child', prompt: 'child' }] })).ok, true);
  assert.equal(peak, 1);
});


class BoundWorkspaceFixture {
  public constructor(public readonly workspaceRoot: string, private readonly output: string) {}
  public async execute() { return { persisted: true, sessionId: 'class-owner', finalText: this.output, steps: 0, events: [] }; }
}

test('class-based bindings retain their prototype method and owned instance state', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-class-'));
  const runner = new WorkflowRunner({ workspaceRoot: root } as SubagentPortsShape, {
    bindStep: () => new BoundWorkspaceFixture(root, 'owned-output'),
  });
  const result = await runner.run({ name: 'class binding', steps: [{ id: 'a', prompt: 'a' }] });
  assert.equal(result.ok, true); assert.equal(result.steps[0]!.output, 'owned-output');
});
