import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { PatchCandidatesTool } from '../../src/kernel/adapters/tool/fs/patchCandidatesTool.ts';
import { WorkspaceFileCoordinator } from '../../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts';
import { StagingWorkspaceProvisioner } from '../../src/kernel/adapters/tool/fs/patchCandidatesTool/stagingWorkspaceProvisioner.ts';
import { SelfVerifyPolicy } from '../../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts';

const setup = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'candidate-isolation-')));
  onTestFinished(() => {
    WorkspaceFileCoordinator.forget(root);
    rmSync(root, { recursive: true, force: true });
  });
  const context = { workspaceRoot: root, sessionId: 'edit' };
  const policy = SelfVerifyPolicy.from({ command: 'npm test' });
  const call = (patch: string) => ({
    name: 'patch_candidates', id: 'trial', arguments: { candidates: [patch, 'invalid patch'] },
  });
  return { root, context, policy, call };
};

const replace = '--- a/file\n+++ b/file\n@@ -1,1 +1,1 @@\n-before\n+candidate\n';

test('无法创建候选恢复日志时，不执行命令也不覆盖源文件', async () => {
  const { root, context, policy, call } = setup();
  const file = join(root, 'file');
  writeFileSync(file, 'before\n');
  mkdirSync(join(root, '.attestkern'));
  writeFileSync(join(root, '.attestkern', 'patch-candidates-journal'), 'occupied');
  let calls = 0;
  const tool = new PatchCandidatesTool(root, { policy, runner: {
    run: async () => { calls++; return { exitCode: 0, output: '', timedOut: false }; },
  } });
  const result = await tool.handle(call(replace), context);
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /无法建立崩溃恢复日志/);
  assert.equal(calls, 0);
  assert.equal(readFileSync(file, 'utf8'), 'before\n');
});

test.each([true, false])('候选试跑期间丢失写租约，保留日志并区分外部编辑 external=%s', async external => {
  const { root, context, policy, call } = setup();
  const file = join(root, 'file');
  writeFileSync(file, 'before\n');
  const tool = new PatchCandidatesTool(root, { policy, runner: {
    run: async () => {
      if (external) writeFileSync(file, 'outside\n');
      // 临时仓库中模拟另一进程接管。原持有者必须放弃恢复写入。
      rmSync(join(root, '.attestkern', 'locks'), { recursive: true });
      return { exitCode: 1, output: 'failed', timedOut: false };
    },
  } });
  const result = await tool.handle(call(replace), context);
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', external ? /file（未确认恢复）/ : /file（仍为补丁后内容）/);
  assert.equal(readFileSync(file, 'utf8'), external ? 'outside\n' : 'candidate\n');
  assert.equal(readdirSync(join(root, '.attestkern', 'patch-candidates-journal')).length, 1);
});

test('隔离候选创建新文件后无退出码，拒绝写回并删除临时试验树', async () => {
  const { root, context, policy, call } = setup();
  const patch = '--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,1 @@\n+candidate\n';
  let trial: string | undefined;
  const tool = new PatchCandidatesTool(root, { policy, staging: true, runner: {
    run: async (_command, cwd) => {
      trial = cwd;
      assert.equal(readFileSync(join(cwd, 'new.txt'), 'utf8'), 'candidate\n');
      return { exitCode: null, output: '', timedOut: false, truncated: true };
    },
  } });
  const result = await tool.handle(call(patch), context);
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /exit=null，truncated=true/);
  assert.ok(trial && trial !== root && !existsSync(trial));
  assert.equal(existsSync(join(root, 'new.txt')), false);
});

test('隔离区引用依赖而复制产物，试验改写不影响父树产物', async () => {
  const { root } = setup();
  for (const folder of ['node_modules', 'dist']) {
    mkdirSync(join(root, folder));
    writeFileSync(join(root, folder, 'marker'), 'base');
  }
  const trial = await new StagingWorkspaceProvisioner().provision(root);
  onTestFinished(() => rmSync(trial, { recursive: true, force: true }));
  assert.equal(realpathSync(join(trial, 'node_modules')), realpathSync(join(root, 'node_modules')));
  writeFileSync(join(trial, 'dist', 'marker'), 'candidate');
  assert.equal(readFileSync(join(root, 'dist', 'marker'), 'utf8'), 'base');
});
