import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'vitest';

const execute = promisify(execFile);

const runConsumer = async (script: string): Promise<unknown> => {
  const consumer = await mkdtemp(join(tmpdir(), 'attestkern-sdk-'));
  try {
    // 模拟本地链接安装，交给宿主进程的 Node 按 package.json#exports 解析包名。
    const scope = join(consumer, 'node_modules', '@attestkern');
    await mkdir(scope, { recursive: true });
    await symlink(join(import.meta.dirname, '../..'), join(scope, 'kernel'), 'junction');
    const fixture = new URL(`../fixtures/sdk-consumer/${script}`, import.meta.url);
    await copyFile(fixture, join(consumer, script));
    const { stdout } = await execute(process.execPath, [script], {
      cwd: consumer,
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
    });
    return JSON.parse(stdout);
  } finally {
    await rm(consumer, { recursive: true, force: true });
  }
};

test('包外宿主从顶层 SDK 解析配置，保留显式覆盖并拒绝非法值', async () => {
  const result = await runConsumer('config.mjs');
  assert.deepEqual(result, { defaultSteps: 0, configuredSteps: 7, explicitSteps: 0 });
}, 40_000);

test('包外宿主通过 /adapters 注册重名模型失败后，默认表保持隔离且可重试', async () => {
  const result = await runConsumer('modelRegistry.mjs');
  assert.deepEqual(result, { model: 'probe-model', inDefaults: false });
}, 40_000);

test('包外宿主通过 /receipts 复核签名回执，识别来源未证实、断链和尾截断', async () => {
  const result = await runConsumer('receipts.mjs');
  assert.deepEqual(result, {
    receiptCount: 3,
    signatureChecked: true,
    commitmentChecked: true,
    compliant: false,
  });
}, 40_000);

test('包外宿主缺少审批、无人应答或沙箱拒绝时，工具不执行且调用与结果配对', async () => {
  const executions = await runConsumer('safety.mjs');
  assert.deepEqual(executions, { defaultDeny: 0, unanswered: 0, sandboxDeny: 0, allowed: 1 });
}, 40_000);
