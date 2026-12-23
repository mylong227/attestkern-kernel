/**
 * M117 配置孤儿清偿的回归（R20 好用收口轮）。
 *
 * 双线审计发现的三处「声明未接线」新实例，本轮逐个闭合：
 * ① **interjection 全链死段**——文件面声明 + 白名单 + 严校验 + configFactory 透传四层齐全，
 *   运行时零消费者（判定器恒用出厂词表；M28 复盘④预留的「核心循环接线」）。现接线：
 *   ResolvedConfig.interjection → InterjectionLexicon.resolve（Agent 构造期唯一实例）→
 *   `Agent.classifyInterjection` / `kernel.classifyInterjection` 能力透出。
 * ② **mcpServers 条目 env/cwd 三缺**——运行时 McpServerConfig 支持并消费，文件面契约
 *   （FileMcpServer）无此二字段、校验器不拦条目内未知键。现补字段 + 未知键 fail-closed。
 * ③ **workspaceTrust SAFE_KEYS 幽灵键**——`contextWindow` 非 KNOWN_KEYS，文件层先拒绝，
 *   分类条目死亡。现删除。
 *
 * 本测试钉住四件事（判据 `m117-config-orphans`）：
 * Ⅰ 配置词表覆盖**真的改变判定**（agent.classifyInterjection 走配置词表）；
 * Ⅱ 缺省零行为变更（无 interjection 段 = 纯出厂词表）；
 * Ⅲ 无事件会话返回 undefined（无话题上下文可判）；
 * Ⅳ mcpServers 文件面：env/cwd 合法放行、未知键拒绝、env/cwd 形状拒绝。
 */
import assert from 'node:assert/strict';
import { afterEach, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdapterCombinationGuard } from '../../src/embed.ts';
import { Agent } from '../../src/kernel/composition/agent.ts';
import { Runtime } from '../../src/kernel/composition/runtime.ts';
import { ConfigFactory } from '../../src/kernel/config/configFactory.ts';
import { ConfigError } from '../../src/kernel/config/configError.ts';
import { MockModel } from '../../src/kernel/adapters/model/mockModel.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { AttestKernel } from '../../src/kernel/bootstrap/attestKernel.ts';
import type { FileConfig } from '../../src/contracts/ports/config/fileConfig.ts';

const WS_ROOT = mkdtempSync(join(tmpdir(), 'attestkern-orphans-'));
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const clean of cleanups) clean();
  cleanups.length = 0;
});

/** 构造 Agent（内存存储 + MockModel；`configExtra` 透传任意 AttestConfig 字段）。 */
const buildAgent = async (configExtra: Record<string, unknown> = {}): Promise<Agent> => {
  const config = ConfigFactory.build({
    workspaceRoot: WS_ROOT,
    maxSteps: 2,
    model: new MockModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    events: new SilentEventPort(),
    ...configExtra,
  });
  return new Agent(await Runtime.createRuntime(config));
};

test('m117-config-orphans: interjection 接线——配置词表覆盖真的改变判定', async () => {
  const agent = await buildAgent({ interjection: { interruptMarkers: ['秋天'] } });
  const result = await agent.runTask('帮我把登录页的按钮改成蓝色', undefined, undefined, 'orphans-related');
  // 出厂词表对该文本判 new-topic（无打断/关联词命中）；配置「秋天」为打断词后判 interrupt-marker。
  const decision = await agent.classifyInterjection(result.sessionId, '帮我写一首关于秋天的诗');
  assert.ok(decision !== undefined);
  assert.equal(decision.reason, 'interrupt-marker');
});

test('m117-config-orphans: 缺省零行为变更（无 interjection 段 = 纯出厂词表）', async () => {
  const agent = await buildAgent();
  const result = await agent.runTask('帮我把登录页的按钮改成蓝色', undefined, undefined, 'orphans-default');
  const decision = await agent.classifyInterjection(result.sessionId, '帮我写一首关于秋天的诗');
  assert.ok(decision !== undefined);
  assert.equal(decision.reason, 'new-topic');
});

test('m117-config-orphans: 无事件会话返回 undefined（无话题上下文可判）', async () => {
  const agent = await buildAgent();
  assert.equal(await agent.classifyInterjection('no-such-session', '随便什么'), undefined);
});

test('m117-config-orphans: embed 句柄透出 classifyInterjection（判定链端到端）', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-orphans-embed-'));
  cleanups.push(() => rmSync(workspaceRoot, { recursive: true, force: true }));
  const kernel = await AttestKernel.create({
    workspaceRoot,
    model: new MockModel(),
    workbench: false,
    receipts: false,
    config: {
      effectJournal: false,
      auditRecords: false,
      events: new SilentEventPort(),
      storage: new MemoryStorage() as unknown as never,
      interjection: { interruptMarkers: ['秋天'] },
    },
  });
  cleanups.push(() => void kernel.close());
  const result = await kernel.runTask('帮我把登录页的按钮改成蓝色');
  const decision = await kernel.classifyInterjection(result.sessionId, '帮我写一首关于秋天的诗');
  assert.ok(decision !== undefined);
  assert.equal(decision.reason, 'interrupt-marker');
});

test('m117-config-orphans: mcpServers 文件面 env/cwd 放行；未知键 / 坏形状 fail-closed', () => {
  const base = {
    name: 'local',
    command: 'node',
    args: ['server.js'],
    env: { NODE_ENV: 'production' },
    cwd: '/tmp/server',
  } as unknown as Record<string, unknown>;
  ConfigError.validateMcpServers({ mcpServers: [base] } as unknown as FileConfig);
  // 未知键（此前 typo 静默忽略——M117 起拒绝）。
  assert.throws(
    () =>
      ConfigError.validateMcpServers({
        mcpServers: [{ ...base, envi: { A: 'b' } }],
      } as unknown as FileConfig),
    (error: Error) => error.message.includes('未知键') && error.message.includes('envi'),
  );
  // env 形状拒绝（值必须全字符串）。
  assert.throws(
    () =>
      ConfigError.validateMcpServers({
        mcpServers: [{ ...base, env: { A: 1 } }],
      } as unknown as FileConfig),
    (error: Error) => error.message.includes('env 必须是字符串键值对象'),
  );
  // cwd 形状拒绝（非空字符串）。
  assert.throws(
    () =>
      ConfigError.validateMcpServers({
        mcpServers: [{ ...base, cwd: '' }],
      } as unknown as FileConfig),
    (error: Error) => error.message.includes('cwd 必须是非空字符串'),
  );
  // review-r20 P2-5：url 形态带 env/cwd 拒绝（远端服务器没有子进程——此前静默忽略）。
  assert.throws(
    () =>
      ConfigError.validateMcpServers({
        mcpServers: [{ name: 'remote', url: 'https://mcp.example.test', env: { A: 'b' } }],
      } as unknown as FileConfig),
    (error: Error) => error.message.includes('env/cwd 仅适用于本地 command 形态'),
  );
});
