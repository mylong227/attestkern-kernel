import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { AttestKernel, DenyApproval, MemoryStorage, MockModel, PolicySandbox } from '../../src/index.ts';

const manifest = (packageManager?: string) =>
  JSON.stringify({ scripts: { test: 'PRIVATE_SCRIPT_FROM_PACKAGE' }, packageManager });

test('SDK 双工作区隔离，显式命令优先；计划不执行、不改文件、关闭后不可复用', async () => {
  const create = (workspaceRoot: string, command?: string) => AttestKernel.create({
    workspaceRoot, model: new MockModel(), storage: new MemoryStorage(), approvals: new DenyApproval(),
    sandbox: new PolicySandbox({ workspaceRoot, allowCommands: false }),
    receipts: false, telemetry: false, workbench: false,
    config: { selfVerify: command ? { enabled: true, command } : { enabled: false } },
  });
  const workspace = async () => {
    const root = await mkdtemp(join(tmpdir(), 'attestkern-sdk-plan-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    return root;
  };
  const a = await workspace();
  const b = await workspace();
  await writeFile(join(a, 'package.json'), manifest());
  await writeFile(join(a, 'yarn.lock'), 'old');
  await writeFile(join(a, 'package-lock.json'), '');
  await writeFile(join(b, 'package.json'), manifest('pnpm@9'));
  const configured = await create(a, 'host test');
  try {
    const inferred = await create(b);
    try {
      const before = await readdir(a);
      const result = configured.planVerification(['src/a.ts', 'yarn.lock', '../no.ts']);
      assert.deepEqual(result.checks, [{ command: 'host test', directory: '.', source: 'configured',
        authorization: 'required', paths: ['src/a.ts', 'yarn.lock'] }]);
      assert.deepEqual(result.gaps.map(gap => gap.reason), ['shared-input', 'unsafe-path']);
      assert.equal(inferred.planVerification(['src/a.ts']).checks[0]?.command, 'pnpm test');
      await writeFile(join(b, 'package.json'), manifest('npm@11'));
      assert.equal(inferred.planVerification(['src/a.ts']).checks[0]?.command, 'npm test');
      assert.equal(configured.planVerification(['src/a.ts']).checks[0]?.command, 'host test');
      assert.equal(await readFile(join(a, 'yarn.lock'), 'utf8'), 'old');
      assert.deepEqual(await readdir(a), before);
    } finally {
      await inferred.close();
    }
  } finally {
    await configured.close();
  }
  assert.throws(() => configured.planVerification(['src/a.ts']));
});
