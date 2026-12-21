/**
 * 宿主接入示例的公开面回归：经包名运行构建产物，验证跨进程和持久化边界。
 * 迁移示例需要本机 Git；`npm run verify` 在 build 后运行契约测试。
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { test } from 'vitest';
import type { AgentResult, StoragePort } from '../../src/index.ts';
import type { WorkflowRunnerOptions, WorkflowStepBinding } from '../../src/embed.ts';
import type { CheckpointMeta } from '../../src/maintenance.ts';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const execute = promisify(execFile);
const runExample = async (name: string): Promise<string> => {
  const { stdout } = await execute(process.execPath, [join(repo, 'examples/host-integration', name)], {
    cwd: repo,
    encoding: 'utf8',
    // 全量 coverage 会并发拉起上千 worker，20s 子进程上限在该负载下偶发假红；
    // 这里只放宽墙钟上限，不改变"两个独立进程"的验证语义。
    timeout: 60_000,
    maxBuffer: 1024 * 1024,
  });
  return stdout;
};

test('公开类型面可声明迁移预览、存储租约与工作流绑定', () => {
  const preview = {} as CheckpointMeta;
  const lease: NonNullable<StoragePort['reserveCreation']> = async (_id: string, onLost?: () => void) => {
    onLost?.();
    return () => undefined;
  };
  const outcome: AgentResult = { sessionId: 'host-owned', steps: 0, events: [] };
  const binding: WorkflowStepBinding = {
    workspaceRoot: repo,
    execute: async (prompt, signal, key) => {
      assert.equal(prompt, 'check');
      assert.equal(signal.aborted, false);
      assert.equal(typeof key, 'string');
      return outcome;
    },
    reconcile: async (_prompt, signal, key) => {
      assert.equal(signal.aborted, false);
      assert.equal(typeof key, 'string');
      return 'retry';
    },
    recover: async (sessionId, signal) => {
      assert.equal(signal.aborted, false);
      return { ...outcome, sessionId };
    },
  };
  const options: WorkflowRunnerOptions = { bindStep: () => binding };
  assert.equal(typeof preview, 'object');
  assert.equal(typeof lease, 'function');
  assert.equal(options.bindStep!(undefined as never, 'run')?.workspaceRoot, repo);
});

test('旧版文件检查点示例先预览、不重复确认，并在迁移后还原事件与文件', async () => {
  const stdout = await runExample('legacy-checkpoint-migration.mjs');
  assert.match(stdout, /\[migrate\] preview/u);
  assert.match(stdout, /\[migrate\] confirmed/u);
  assert.match(stdout, /repeated confirm .*CONFLICT/u);
  assert.match(stdout, /\[rollback\] restored checkpoint events and Git-tracked file/u);
});

test('自定义存储示例用两个独立进程证明持有者优先且释放后可续跑', async () => {
  const stdout = await runExample('leased-session.mjs');
  assert.match(stdout, /\[lease\] second process rejected before model execution/u);
  assert.match(stdout, /\[lease\] released; later process resumed the persisted session/u);
}, 90_000);

test('工作流业务回执示例覆盖持久化对账、条件重试、挂起恢复与核对中取消', async () => {
  const stdout = await runExample('workflow-business-receipts.mjs');
  for (const tag of ['[reconcile]', '[retry]', '[recover]', '[cancel]']) {
    assert.ok(stdout.includes(tag), `示例缺少行为证据 ${tag}`);
  }
  assert.match(stdout, /orders=1/u);
  assert.match(stdout, /same idempotency key/u);
  assert.match(stdout, /prevented execute even on retry/u);
}, 90_000);
