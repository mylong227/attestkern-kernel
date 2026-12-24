import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'vitest';

const execute = promisify(execFile);

const runConsumer = async (script: string, inspect?: (stderr: string) => void): Promise<unknown> => {
  const consumer = await mkdtemp(join(tmpdir(), 'attestkern-sdk-'));
  try {
    // 模拟本地链接安装，交给宿主进程的 Node 按 package.json#exports 解析包名。
    const scope = join(consumer, 'node_modules', '@attestkern');
    await mkdir(scope, { recursive: true });
    const root = join(import.meta.dirname, '../..');
    await symlink(root, join(scope, 'kernel'), 'junction');
    const fixture = new URL(`../fixtures/sdk-consumer/${script}`, import.meta.url);
    await copyFile(fixture, join(consumer, script));
    if (script.endsWith('.mts')) {
      // 在包外只解析构建产物的声明，避免仓内源码掩盖类型导出缺失。
      await execute(process.execPath, [
        join(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '--strict', '--exactOptionalPropertyTypes',
        '--module', 'NodeNext', '--target', 'ES2023', '--typeRoots', join(root, 'node_modules/@types'),
        '--types', 'node', script,
      ], { cwd: consumer, timeout: 60_000 });
    }
    const { stdout, stderr } = await execute(process.execPath, [script], {
      cwd: consumer,
      env: { ...process.env, ATTESTKERN_LOG_LEVEL: 'info' },
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
    });
    inspect?.(stderr);
    return JSON.parse(stdout);
  } finally {
    await rm(consumer, { recursive: true, force: true });
  }
};

test('包外宿主按迁移表切换四个旧入口，默认工作流步骤仍能执行', async () => {
  assert.deepEqual(await runConsumer('legacyEntries.mts'), { status: 'done' });
}, 100_000);

test('包外宿主从顶层 SDK 解析配置，保留显式覆盖并拒绝非法值', async () => {
  const result = await runConsumer('config.mjs');
  assert.deepEqual(result, { defaultSteps: 0, configuredSteps: 7, explicitSteps: 0 });
}, 40_000);

test('包外调用方经 /runtime 解析 SDK 传出的 HTTP 和预览限额，显式值优先且越界拒绝', async () => {
  assert.deepEqual(await runConsumer('hostLimits.mjs'), { http: 5, preview: 3 });
}, 40_000);

test('包外宿主按需加载可选实现，缺少语言服务器和 FFmpeg 时报告失败', async () => {
  const result = await runConsumer('optionalCapabilities.mjs');
  assert.deepEqual(result, {
    beforeUse: [],
    afterUse: [
      'media/gifDecoder.js', 'adapters/media/ffmpegFrameExtractor.js',
      'adapters/lsp/lspProcessAdapter.js', 'plugin/installedPluginLoader.js',
    ],
  });
}, 40_000);

test('包外宿主通过 /adapters 注册重名模型失败后，默认表保持隔离且可重试', async () => {
  const result = await runConsumer('modelRegistry.mjs');
  assert.deepEqual(result, { model: 'probe-model', inDefaults: false });
}, 40_000);

test('包外问答协议只调用公开任务端口，拒绝冲突、缺依赖和越权请求，卸载后回收方法', async () => {
  const result = await runConsumer('askProtocol.mjs');
  assert.deepEqual(result, { method: 'probe.v1.ask', answer: '已收到', remaining: [] });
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

test('新启动拒绝错误安全档位，脱敏记录实际配置、回退来源和续跑时的策略变化', async () => {
  const result = await runConsumer('startup.mjs', stderr => {
    assert.doesNotMatch(stderr, /private-duration|private-principal/u);
    const entries = stderr.split(/\r?\n/u).filter(line => line.startsWith('{')).map(line => JSON.parse(line));
    const startup = entries.find(entry => entry.msg === 'config.resolved');
    assert.equal(startup.sources.maxSteps, 'env');
    assert.equal(startup.sources.auditRecords, 'default');
    assert.equal(startup.sources.effectJournal, 'config');
    assert.equal(startup.effective.maxSteps, 3);
    assert.equal(startup.effective.intentPolicy, 'enforce');
    const fallback = entries.find(entry => entry.msg === 'runtimeFlags.invalid_duration');
    assert.equal(fallback.name, 'ATTESTKERN_LOOP_MAX_MS');
    assert.equal(fallback.from, 'env');
    assert.equal(fallback.source, 'default');
    const changes = entries.filter(entry => entry.msg === 'config.policy.updated');
    assert.equal(changes.length, 1);
    assert.equal(changes[0].source, 'resume');
    assert.notEqual(changes[0].previous, changes[0].current);
    assert.match(changes[0].current, /^[a-f0-9]{64}$/u);
  });
  assert.deepEqual(result, { resumed: true });
}, 40_000);
