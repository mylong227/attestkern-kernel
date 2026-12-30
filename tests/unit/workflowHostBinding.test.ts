import { existsSync, linkSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { WorkflowWrites } from '../fixtures/workflowWrites.ts';
import { WorkflowRunner } from '../../src/kernel/composition/workflowRunner.ts';
import { WorkflowRunLog } from '../../src/kernel/autonomy/workflowRunLog.ts';
import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import type { SubagentPortsShape } from '../../src/contracts/ports/subagent/subagentPortsShape.ts';
import type { AgentResult } from '../../src/contracts/ports/runtime/agent/agentResult.ts';

const ports = (workspaceRoot: string): SubagentPortsShape => ({ workspaceRoot, maxSteps: 2 } as SubagentPortsShape);
const outcome = (): AgentResult => ({ sessionId: 'host', persisted: true, finalText: 'done', steps: 1, events: [] });

test.each([
  ['throw', {}, true],
  ['aborted', { aborted: true }, true],
  ['gate', { verificationState: 'failed' }, true],
  ['failed', { verification: { schemaVersion: 1, state: 'failed', source: 'turn-end', reason: 'nonzero-exit' } }, true],
  ['cancelled', { verification: { schemaVersion: 1, state: 'cancelled', source: 'turn-end', reason: 'cancelled' } }, true],
  ['denied', { verification: { schemaVersion: 1, state: 'inconclusive', source: 'turn-end', reason: 'denied' } }, true],
  ['suspended', { interrupted: true, verificationState: 'failed' }, false],
  ['unsaved', { persisted: false, aborted: true }, false],
  ['unknown', { persisted: undefined, aborted: true }, false],
] as const)('failed writes use the same conditional rollback unless reconciliation is required: %s', async (mode, change, rollback) => {
  const root = mkdtempSync(join(tmpdir(), 'workflow-terminal-'));
  const file = join(root, 'output');
  const calls: string[] = [];
  const updates: string[] = [];
  try {
    writeFileSync(file, 'before');
    const runner = new WorkflowRunner(ports(root), {
      persist: true,
      onNodeUpdate: event => { if (event.id === 'write') updates.push(event.status); },
      bindStep: step => ({
        workspaceRoot: root, execute: async (_prompt, _signal, _key, record) => {
          calls.push(step.id);
          writeFileSync(file, 'after');
          record?.(WorkflowWrites.effect('output', 'before', 'after'));
          if (mode === 'throw') throw new AttestError(ErrorCode.CONFLICT, 'after write');
          return { ...outcome(), ...change };
        },
      }),
    });
    const result = await runner.run({ steps: [
      { id: 'write', prompt: 'work', writes: ['output'], rollbackOnFailure: true },
      { id: 'read', prompt: 'use result', dependsOn: ['write'], tools: [] },
    ] });
    expect(result.ok).toBe(false);
    expect(calls).toEqual(['write']);
    expect(updates).toEqual(['running', 'failed']);
    expect(result.steps.map(step => step.status)).toEqual(['failed', 'blocked']);
    expect(result.steps[0]?.ok).toBe(false);
    expect(result.steps[0]?.rollback).toEqual(rollback ? { restored: 1, skipped: [] } : undefined);
    expect(readFileSync(file, 'utf8')).toBe(rollback ? 'before' : 'after');
    if (!rollback) {
      expect(result.steps[0]?.recovery?.sessionId).toBe('host');
      expect((await runner.resume(result.runId)).ok).toBe(false);
      expect(calls).toEqual(['write']);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test.each(['edit', 'delete', 'create', 'unconfirmed', 'replacement'])(
  'one external change preserves the entire failed write set: %s', async mode => {
    const root = mkdtempSync(join(tmpdir(), 'wf-external-'));
    const old = join(root, 'old');
    const other = join(root, 'other');
    const added = join(root, 'added');
    try {
      writeFileSync(old, 'original');
      writeFileSync(other, 'before');
      const runner = new WorkflowRunner(ports(root), { bindStep: () => ({
        workspaceRoot: root, execute: async (_prompt, _signal, _key, record) => {
          writeFileSync(other, 'known');
          record?.(WorkflowWrites.effect('other', 'before', 'known'));
          writeFileSync(old, 'agent');
          if (mode !== 'unconfirmed') record?.(WorkflowWrites.effect('old', 'original', 'agent'));
          if (mode === 'edit') writeFileSync(old, 'editor');
          if (mode === 'create') writeFileSync(added, 'editor');
          if (mode === 'delete' || mode === 'replacement') rmSync(old);
          if (mode === 'replacement') writeFileSync(old, 'agent');
          throw new AttestError(ErrorCode.CONFLICT, 'host failure');
        },
      }) });
      const result = await runner.run({ steps: [
        { id: 'one', prompt: 'work', rollbackOnFailure: true, writes: ['other', 'old', 'added'] },
      ] });
      expect(result.ok).toBe(false);
      expect(result.steps[0]?.rollback?.restored).toBe(0);
      expect(result.steps[0]?.rollback?.skipped).toHaveLength(3);
      expect(readFileSync(other, 'utf8')).toBe('known');
      if (mode === 'delete') expect(existsSync(old)).toBe(false);
      else expect(readFileSync(old, 'utf8')).toBe(mode === 'edit' ? 'editor' : 'agent');
      if (mode === 'create') expect(readFileSync(added, 'utf8')).toBe('editor');
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
);

test.each(['lost', 'before-delivery', 'unknown', 'timeout', 'no-reconciliation'])(
  'a retry must reconcile the same durable intent: %s', async mode => {
    const root = mkdtempSync(join(tmpdir(), 'wf-retry-'));
    const keys: string[] = [];
    const calls: string[] = [];
    let effects = 0;
    const log = new WorkflowRunLog(root);
    const runner = new WorkflowRunner(ports(root), { persist: true, bindStep: (_step, runId) => ({
      workspaceRoot: root,
      execute: async (_prompt, _signal, key) => {
        calls.push('execute');
        keys.push(key!);
        expect(log.read(runId).interrupted.has('one')).toBe(true);
        if (calls.length === 1 && mode === 'before-delivery') throw new AttestError(ErrorCode.NOT_READY, 'not delivered');
        effects++;
        if (calls.length === 1) throw new AttestError(ErrorCode.CONFLICT, 'response lost');
        return outcome();
      },
      ...(mode === 'no-reconciliation' ? {} : {
        reconcile: async (_prompt: string, _signal: AbortSignal, key?: string) => {
          calls.push('reconcile');
          keys.push(key!);
          if (mode === 'timeout') return new Promise<AgentResult>(() => undefined);
          if (mode === 'unknown') throw new AttestError(ErrorCode.NOT_READY, 'unavailable');
          return effects ? outcome() : 'retry' as const;
        },
      }),
    }) });
    try {
      const result = await runner.run({ steps: [
        { id: 'one', prompt: 'work', writes: ['file'], tools: [], maxAttempts: 3, ...(mode === 'timeout' ? { timeoutMs: 100 } : {}) },
      ] });
      expect(result.ok).toBe(mode === 'lost' || mode === 'before-delivery');
      expect(calls).toEqual(mode === 'no-reconciliation' ? ['execute'] :
        mode === 'before-delivery' ? ['execute', 'reconcile', 'execute'] : ['execute', 'reconcile']);
      expect(new Set(keys).size).toBe(1);
      expect(keys[0]).toMatch(/^[a-f0-9]{64}$/u);
      expect(effects).toBe(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
);

test.each(['missing', 'changed', 'unchanged', 'contradiction'])(
  'write receipts require confirmation and matching artifacts before downstream use: %s', async mode => {
    const root = mkdtempSync(join(tmpdir(), 'wf-current-'));
    const path = join(root, 'output');
    const calls: string[] = [];
    const runner = new WorkflowRunner(ports(root), { persist: true, bindStep: step => ({
      workspaceRoot: root, execute: async () => {
        calls.push(step.id);
        if (step.id === 'one') writeFileSync(path, 'created');
        return outcome();
      },
      reconcile: async () => {
        calls.push('reconcile');
        return mode === 'contradiction' ? 'retry' as const : outcome();
      },
    }) });
    try {
      const first = await runner.run({ steps: [
        { id: 'one', prompt: 'work', writes: ['output'], tools: [] },
        { id: 'two', prompt: 'consume', dependsOn: ['one'], tools: [] },
      ] });
      expect(first.ok).toBe(true);
      if (mode === 'missing') rmSync(path);
      if (mode === 'changed') writeFileSync(path, 'editor');
      const next = await runner.resume(first.runId);
      expect(next.resumed).toEqual([]);
      expect(next.ok).toBe(mode === 'unchanged');
      expect(calls).toEqual(mode === 'unchanged' ? ['one', 'two', 'reconcile', 'two'] : ['one', 'two', 'reconcile']);
      if (mode === 'missing') expect(existsSync(path)).toBe(false);
      if (mode === 'changed') {
        expect((await runner.resume(first.runId)).ok).toBe(false);
        expect(readFileSync(path, 'utf8')).toBe('editor');
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
);

test.each([
  ['src/file', 'src/file', 1], ['src', 'src/file', 1], ['src/a', 'src/b', 2],
  ['actual/file', 'alias/file.bak', 1], ['actual/file', 'alias/file.', 1],
  ['actual/file', 'alias/file', 1], ['actual/new/sub', 'alias/new/sub', 1],
  ['actual/new', 'alias/new/sub', 1], ['actual/file', 'linked', 1], ['actual/file', 'alias/other', 2],
  ['actual/file', 'dangling/file', 1],
] as const)(
  'explicit writes govern host scheduling even with no tools: %s, %s', async (left, right, expected) => {
    const root = mkdtempSync(join(tmpdir(), 'wf-explicit-'));
    let active = 0;
    let peak = 0;
    const runner = new WorkflowRunner(ports(root), { maxConcurrency: 2, bindStep: () => ({
      workspaceRoot: root, execute: async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise<void>(resolve => setImmediate(resolve));
        active--;
        return outcome();
      },
    }) });
    try {
      mkdirSync(join(root, 'actual'));
      symlinkSync(join(root, 'actual'), join(root, 'alias'), 'junction');
      writeFileSync(join(root, 'actual', 'file'), 'original');
      if (right === 'linked') linkSync(join(root, 'actual', 'file'), join(root, 'linked'));
      if (right === 'dangling/file') symlinkSync(join(root, 'missing'), join(root, 'dangling'), 'junction');
      const result = await runner.run({ steps: [left, right].map((path, i) => ({
        id: 'step' + i, prompt: 'work', writes: [path], tools: [],
      })) });
      expect(result.ok).toBe(true);
      expect(peak).toBe(expected);
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
);

test('host binding is retained across retries and rollback targets its workspace', async () => {
  const root = mkdtempSync(join(tmpdir(), 'workflow-binding-'));
  const bound = join(root, 'bound'); mkdirSync(bound);
  writeFileSync(join(root, 'out.txt'), 'parent'); writeFileSync(join(bound, 'out.txt'), 'original');
  let bindings = 0; let attempts = 0;
  const runner = new WorkflowRunner(ports(root), { bindStep: () => {
    bindings += 1;
    return { workspaceRoot: bound, reconcile: async () => 'retry' as const,
      execute: async (_prompt, _signal, _key, recordWrite) => {
        attempts += 1;
        if (attempts === 1) throw new AttestError(ErrorCode.NOT_READY, 'before delivery');
        writeFileSync(join(bound, 'out.txt'), 'changed');
        recordWrite?.(WorkflowWrites.effect('out.txt', 'original', 'changed'));
        throw new AttestError(ErrorCode.CONFLICT, 'after write');
      } };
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
