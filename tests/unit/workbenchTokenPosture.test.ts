/**
 * 工作台令牌姿态（R4/p08-4）。
 *
 * 缺陷：生效令牌 = `options.token ?? ATTESTKERN_SERVE_TOKEN ?? ''`，装配器却只判显式 option ⇒
 * env-only 部署同时得到「无令牌」的假安全告警与 `securityPosture.workbenchToken: false` 的假审计。
 *
 * 判据：姿态/句柄/能力清单都读**同一个**回落点（`WorkbenchServer.effectiveTokenOf`）。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import {
  AttestKernel,
  AutoApproval,
  MemoryStorage,
  MockModel,
  PassthroughSandbox,
} from '../../src/index.ts';
import { KernelEnv } from '../../src/kernel/config/kernelEnv.ts';
import { ServerAuthGuard } from '../../src/kernel/security/serverAuthGuard.ts';
import { WorkbenchServer } from '../../src/kernel/workbench/workbenchServer.ts';

const workspaceOf = async (): Promise<string> => await mkdtemp(join(tmpdir(), 'attestkern-wb-token-'));

const withEnv = async (
  token: string | undefined,
  run: () => Promise<void>,
): Promise<void> => {
  const env = { ...KernelEnv.current() };
  if (token === undefined) delete env[ServerAuthGuard.TOKEN_ENV];
  else env[ServerAuthGuard.TOKEN_ENV] = token;
  await KernelEnv.withSnapshot(env, run);
};

test('R4/p08-4：effectiveTokenOf 三档（option / env / none）', () => {
  const withToken = (): void => {
    assert.deepEqual(WorkbenchServer.effectiveTokenOf(undefined), {
      token: 'from-env',
      source: 'env',
    });
    assert.deepEqual(WorkbenchServer.effectiveTokenOf('explicit'), {
      token: 'explicit',
      source: 'option',
    });
    assert.deepEqual(WorkbenchServer.effectiveTokenOf(''), { token: '', source: 'none' });
  };
  void KernelEnv.withSnapshot(
    { ...KernelEnv.current(), [ServerAuthGuard.TOKEN_ENV]: 'from-env' },
    withToken,
  );
  void KernelEnv.withSnapshot({ ...KernelEnv.current(), [ServerAuthGuard.TOKEN_ENV]: '' }, () => {
    assert.deepEqual(WorkbenchServer.effectiveTokenOf(undefined), { token: '', source: 'none' });
  });
});

test('R4/p08-4：env-only 部署的句柄与能力清单如实报告「已配令牌」', async () => {
  const workspaceRoot = await workspaceOf();
  try {
    await withEnv('env-only-token', async () => {
      const kernel = await AttestKernel.create({
        workspaceRoot,
        model: new MockModel(),
        storage: new MemoryStorage(),
        approvals: new AutoApproval(),
        sandbox: new PassthroughSandbox(),
        riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
        receipts: false,
        workbench: true,
      });
      try {
        const handle = kernel.workbench;
        assert.ok(handle !== undefined);
        assert.equal(handle.token, 'env-only-token', '句柄必须记录生效令牌（env 回落也算）');
        assert.equal(handle.tokenSource, 'env');
        assert.equal(
          kernel.capabilities().securityPosture.workbenchToken,
          true,
          'env 生效时不得再报「无令牌」（旧实现 false = 假审计）',
        );
      } finally {
        await kernel.close();
      }
    });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test('R4/p08-4：显式令牌优先于 env，且来源标为 option', async () => {
  const workspaceRoot = await workspaceOf();
  try {
    await withEnv('env-token', async () => {
      const kernel = await AttestKernel.create({
        workspaceRoot,
        model: new MockModel(),
        storage: new MemoryStorage(),
        approvals: new AutoApproval(),
        sandbox: new PassthroughSandbox(),
        riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
        receipts: false,
        workbench: { token: 'explicit-token' },
      });
      try {
        assert.equal(kernel.workbench?.token, 'explicit-token');
        assert.equal(kernel.workbench?.tokenSource, 'option');
        assert.equal(kernel.capabilities().securityPosture.workbenchToken, true);
      } finally {
        await kernel.close();
      }
    });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test('R4/p08-4：无令牌时姿态为 none（回环 + Origin/Host 两道防线）', async () => {
  const workspaceRoot = await workspaceOf();
  try {
    await withEnv(undefined, async () => {
      const kernel = await AttestKernel.create({
        workspaceRoot,
        model: new MockModel(),
        storage: new MemoryStorage(),
        approvals: new AutoApproval(),
        sandbox: new PassthroughSandbox(),
        riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
        receipts: false,
        workbench: true,
      });
      try {
        assert.equal(kernel.workbench?.token, undefined);
        assert.equal(kernel.workbench?.tokenSource, 'none');
        assert.equal(kernel.capabilities().securityPosture.workbenchToken, false);
      } finally {
        await kernel.close();
      }
    });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});
