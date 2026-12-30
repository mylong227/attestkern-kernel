import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AttestKernel, AutoApproval, ErrorCode, MemoryStorage, MockModel } from '../../src/index.ts';

test('SDK 受信测试端口经审批、执行、回收，合并日志不能代替独立证据', async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'verify-contract-'));
  const command = 'node --test test.cjs';
  const selfVerify = { enabled: true, command, cooldownMs: 0, maxRunsPerSession: 2 };
  const ids = new Set<string>();
  let reads = 0;
  let closed = 0;
  try {
    await writeFile(join(workspaceRoot, 'test.cjs'), "require('node:test').test('one', () => {});\n");
    const kernel = await AttestKernel.create({
      workspaceRoot, model: new MockModel(), storage: new MemoryStorage(), approvals: new AutoApproval(),
      minimumIsolation: { trust: 'trusted', policyVersion: 'fixture-v1', required: [] },
      sandbox: {
        name: 'verification-fixture',
        isolationEvidence: () => ({
          workspaceRoot, backend: 'verification-fixture', policyVersion: 'fixture-v1',
          platform: process.platform, expiresAtMs: Number.MAX_SAFE_INTEGER, axes: {},
        }),
        check: async () => ({ allowed: true }),
        wrapCommand: (text, cwd) => {
          assert.equal(cwd, workspaceRoot);
          assert.equal(text, command);
          return command;
        },
      },
      receipts: false, telemetry: false, workbench: false,
      config: {
        selfVerify: {
          ...selfVerify,
          reporter: {
            begin: request => {
              assert.equal(request.sessionId, 'test');
              assert.equal(request.workspaceRoot, workspaceRoot);
              assert.match(request.commandId, /^[a-f0-9]{64}$/u);
              ids.add(request.attemptId);
              return {
                read: () => ++reads === 1 ? { total: 1, passed: 1, failed: 0 } : undefined,
                close: () => { closed++; },
              };
            },
          },
        },
      },
    });
    try {
      assert.equal(typeof kernel.config.selfVerify?.reporter?.begin, 'function');
      for (const expected of ['passed', 'inconclusive']) {
        const gate = kernel.runtime.completionGateFactory?.({
          selfVerify, workspaceRoot, observeRevision: async () => 'fixture-revision',
          tools: { name: 'fixture', list: () => [], execute: async call => ({ callId: call.id, ok: false }) },
        });
        const result = await gate?.assess?.('test');
        assert.equal(result?.verification.state, expected, JSON.stringify(result));
        assert.ok(ids.has(result?.verification.attemptId ?? ''));
      }
      assert.equal(ids.size, 2);
      assert.equal(closed, 2);
      const exhausted = kernel.runtime.completionGateFactory?.({
        selfVerify, workspaceRoot, observeRevision: async () => 'fixture-revision',
        tools: { name: 'fixture', list: () => [], execute: async call => ({ callId: call.id, ok: false }) },
      });
      assert.equal((await exhausted?.assess?.('test'))?.verification.reason, 'budget-exhausted');
      assert.equal(ids.size, 2);
    } finally {
      await kernel.close();
    }
    await assert.rejects(AttestKernel.create({
      workspaceRoot, config: { selfVerify: { enabled: true, reporter: { begin: 'from-file' } as never } },
      receipts: false, telemetry: false, workbench: false,
    }), { code: ErrorCode.CONFIG_ERROR });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});
