/**
 * 配置面收口（R4/p07-4 / p07-5 / p07-6）：
 *
 *  - `mcpServers[*].args` 必须是字符串数组（字符串会被连接器展开成逐字符参数、对象/数字抛裸
 *    TypeError）；`command: ""` 不算「有命令」；
 *  - `ConfigFile.load` 与 `readStrict`/`save` 同口径（别名归一 + 枚举/类型校验 + 未知键拦截）；
 *  - 配置里的路径型字段统一「相对路径按 workspaceRoot 解析 + 工作区遏制」（`plugin.dir` /
 *    `capflow.policyPath`）。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { ConfigError } from '../../src/kernel/config/configError.ts';
import { ConfigFile } from '../../src/kernel/config/configFile.ts';
import { ConfigFactory } from '../../src/kernel/config/configFactory.ts';
import { ConfigPathResolver } from '../../src/kernel/config/configPathResolver.ts';
import { ConfigFieldGuard } from '../../src/kernel/config/configError/configFieldGuard.ts';
import { AttestConfigInput } from '../../src/kernel/bootstrap/attestConfigInput.ts';
import { AttestKernel } from '../../src/kernel/bootstrap/attestKernel.ts';
import { ConfigSliceFieldGuard } from '../../src/kernel/config/configError/configSliceFieldGuard.ts';
import { turnLimitsSlice } from '../../src/kernel/config/slices/turnLimitsSlice.ts';
import { WorkspaceTrust } from '../../src/kernel/config/workspaceTrust.ts';
import { ENV } from '../../src/contracts/ports/config/envName.ts';
import { PluginStackAssembler } from '../../src/kernel/config/pluginStackAssembler.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { MockModel } from '../../src/kernel/adapters/model/mockModel.ts';
import type { AttestConfig } from '../../src/contracts/ports/config/attestConfig.ts';
import type { SandboxPort } from '../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';

test('配置入口拒绝字符串形式的布尔字段和无法识别的 MCP 认证方式', () => {
  assert.throws(() => ConfigFieldGuard.validateBooleanFields({ approvalSuspend: 'false' as never }), /布尔值/u);
  assert.throws(() => ConfigError.validateConfig({
    mcpServers: [{ name: 'server', url: 'https://local.test/mcp', auth: { type: 'bad' } as never }],
  }), /auth/u);
});

const workspaceOf = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-config-path-'));
  return dir;
};

const toolsStub = {} as unknown as ToolPort;
const sandboxStub = {} as unknown as SandboxPort;

const configOf = (workspaceRoot: string, plugin: AttestConfig['plugin']): AttestConfig =>
  ({ workspaceRoot, maxSteps: 0, plugin }) as AttestConfig;

const withDir = (run: (dir: string) => void): void => {
  const dir = workspaceOf();
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('嵌入配置拒绝继承隔离策略、非普通对象、隐藏键与非法字段值', () => {
  const sdk = new AttestConfigInput();
  const inherited = Object.setPrototypeOf({}, { minimumIsolation: {} });
  assert.throws(() => sdk.resolve(inherited, {}), /必须由宿主直接声明/u);
  const indirect = Object.setPrototypeOf({}, { maxSteps: 1 });
  assert.throws(() => sdk.resolve({ config: indirect }, {}), /必须是配置对象/u);
  const hidden = Object.defineProperty({}, 'maxSteps', { value: 2, enumerable: false });
  const symbol = { [Symbol('hidden')]: true, maxSteps: 1 };
  for (const config of [hidden, symbol]) {
    assert.throws(() => sdk.resolve({ config }, {}), /未知或不可枚举/u);
  }
  assert.throws(() => sdk.resolve({ config: { auditRecords: null as never } }, {}), /auditRecords/u);
  assert.throws(() => sdk.resolve({ config: { auditPrincipal: 42 as never } }, {}), /auditPrincipal/u);
});

test('配置切片根错误保留字段定位，审计开关由启动切片拒绝字符串', async () => {
  assert.deepEqual(turnLimitsSlice.issuePaths(null), ['<root>']);
  assert.throws(() => ConfigSliceFieldGuard.parse(turnLimitsSlice.schema, []), /<root>/u);
  const workspaceRoot = workspaceOf();
  try {
    await assert.rejects(AttestKernel.create({
      workspaceRoot, workbench: false, telemetry: false, receipts: false, config: { auditRecords: 'false' as never },
    }), /auditRecords/u);
  } finally { rmSync(workspaceRoot, { recursive: true, force: true }); }
});

test('嵌入配置来源标记区分环境和宿主，工作区不能擅自改变审批挂起策略', () => {
  const sdk = new AttestConfigInput();
  const env = { [ENV.maxSteps]: '4', [ENV.intentPolicy]: 'shadow' };
  const input = sdk.resolve({ providerPresets: [] }, env);
  assert.deepEqual(input.configPart.providerPresets, []);
  assert.equal(input.maxSteps, 4);
  assert.equal(input.sources.maxSteps, 'env');
  assert.equal(input.sources.intentPolicy, 'env');
  const override = sdk.resolve({ maxSteps: 1, config: { maxSteps: 3 } }, env);
  assert.equal(override.maxSteps, 1);
  assert.equal(override.sources.maxSteps, 'host');
  withDir(workspace => {
    const projectPath = join(workspace, 'attestkern.json');
    const layer = { approvalSuspend: true };
    writeFileSync(projectPath, JSON.stringify(layer));
    const decision = WorkspaceTrust.resolve({ workspace, projectPath, userHomedir: workspace, grant: false });
    assert.equal(decision.ignored.find(item => item.key === 'approvalSuspend')?.summary, 'true');
    assert.deepEqual(WorkspaceTrust.filter(layer, 'project', decision), {});
  });
});

test('显式安装插件后找不到目录，不产生幽灵服务，延迟加载可重复收口', async () => {
  const dir = workspaceOf();
  try {
    const stack = new PluginStackAssembler().assemble(
      configOf(dir, { enabled: true, dir: 'absent' }), toolsStub, sandboxStub,
    );
    assert.ok(stack);
    try {
      assert.deepEqual(await stack.loadInstalled(), []);
      assert.deepEqual(stack.names(), []);
      assert.deepEqual(await stack.loadInstalled(), []);
    } finally { await stack.disposeAll(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('R4/p07-4：mcpServers[*].args 必须是字符串数组', () => {
  const server = (args: unknown): Record<string, unknown> => ({
    mcpServers: [{ name: 'demo', command: 'npx', args }],
  });
  for (const bad of ['-y server', 42, { 0: '-y' }, ['-y', 42], ['-y', ''], null]) {
    assert.throws(
      () => ConfigError.normalizeConfig(server(bad)),
      /args 必须是字符串数组/u,
      `args=${JSON.stringify(bad)} 必须被拒（静默错参数比报错更危险）`,
    );
  }
  const ok = ConfigError.normalizeConfig(server(['-y', '@scope/server']));
  assert.deepEqual(
    (ok.mcpServers as readonly { args?: readonly string[] }[])[0]?.args,
    ['-y', '@scope/server'],
  );
});

test('R4/p07-4：空 command 不算「有命令」；url 形态不接受 args', () => {
  assert.throws(
    () => ConfigError.normalizeConfig({ mcpServers: [{ name: 'demo', command: '' }] }),
    /需二选一/u,
  );
  assert.throws(
    () =>
      ConfigError.normalizeConfig({
        mcpServers: [{ name: 'demo', url: 'https://x.example/mcp', args: ['-y'] }],
      }),
    /仅适用于本地 command 形态/u,
  );
});

test('R4/p07-5：ConfigFile.load 与 readStrict 同口径（类型/枚举 fail-closed）', () => {
  withDir((dir) => {
    const path = join(dir, 'attestkern.json');
    const file = new ConfigFile();
    writeFileSync(
      path,
      JSON.stringify({
        model: { baseUrl: 'https://gw.internal/v1', model: 'm' },
        agent: { maxSteps: 12 },
      }),
      'utf8',
    );
    const loaded = file.load(path);
    assert.equal(loaded.baseUrl, 'https://gw.internal/v1');
    assert.equal(loaded.maxSteps, 12);

    // 类型错：字符串数字不得被静默收下（旧实现 load 跳过 normalizeConfig，返回 "12"）。
    writeFileSync(path, JSON.stringify({ agent: { maxSteps: '12' } }), 'utf8');
    assert.throws(() => file.load(path), /maxSteps/u);

    // 枚举越界：旧实现整段跳过枚举校验。
    writeFileSync(path, JSON.stringify({ approval: { approval: 'Auto' } }), 'utf8');
    assert.throws(() => file.load(path), /approval/u);

    // 未知键同样拦截（与 normalizeConfig 同一张 KNOWN_KEYS）。
    writeFileSync(path, JSON.stringify({ nope: 'x' }), 'utf8');
    assert.throws(() => file.load(path), /未知配置键/u);

    // 旧扁平文件仍可读（迁移兼容不受影响）。
    writeFileSync(path, JSON.stringify({ model: 'legacy', maxSteps: 2 }), 'utf8');
    assert.equal(file.load(path).model, 'legacy');
  });
});

test('R4/p07-6：plugin.dir 相对基准 = workspaceRoot（不再跟随进程 cwd）', () => {
  withDir((dir) => {
    mkdirSync(join(dir, 'plugins'), { recursive: true });
    assert.equal(
      ConfigPathResolver.resolve('plugin.dir', 'plugins', dir),
      join(dir, 'plugins'),
    );
    const explicit = new PluginStackAssembler().assemble(
      configOf(dir, { enabled: true, dir: 'plugins' }),
      toolsStub,
      sandboxStub,
    );
    assert.equal(explicit?.pluginsDir, join(dir, 'plugins'), '显式相对值必须落在工作区内');

    const fallback = new PluginStackAssembler().assemble(
      configOf(dir, { enabled: true }),
      toolsStub,
      sandboxStub,
    );
    assert.equal(
      fallback?.pluginsDir,
      join(dir, '.attestkern', 'plugins'),
      '缺省值与显式值同一基准（旧实现显式值走 cwd）',
    );
  });
});

test('R4/p07-6：相对路径越界在装配期 fail-closed；绝对路径是显式意图（留 warn）', () => {
  withDir((dir) => {
    assert.throws(
      () => ConfigPathResolver.resolve('plugin.dir', '../outside', dir),
      /解析失败/u,
    );
    assert.throws(
      () => ConfigPathResolver.resolve('capflow.policyPath', '../policy.json', dir),
      /解析失败/u,
    );
    assert.throws(
      () =>
        new PluginStackAssembler().assemble(
          configOf(dir, { enabled: true, dir: '../plugins' }),
          toolsStub,
          sandboxStub,
        ),
      /plugin\.dir/u,
    );
    // 绝对路径不受工作区基准影响（运维托管目录的显式意图），不再静默改变——也不拒绝。
    const absolute = join(dir, '..', 'policy.json');
    assert.equal(ConfigPathResolver.resolve('capflow.policyPath', absolute, dir), absolute);
    assert.equal(ConfigPathResolver.resolveOptional('plugin.dir', undefined, dir), undefined);
  });
});

test('R4/p07-6：capflow.policyPath 经 ConfigFactory 解析为工作区内绝对路径', () => {
  const dir = workspaceOf();
  try {
    const policy = join(dir, 'capflow-policy.json');
    writeFileSync(
      policy,
      JSON.stringify({ version: 1, rules: [], defaultAction: 'allow' }),
      'utf8',
    );
    const buildWith = (policyPath: string): ReturnType<typeof ConfigFactory.build> =>
      ConfigFactory.build({
        workspaceRoot: dir,
        maxSteps: 0,
        model: new MockModel(),
        storage: new MemoryStorage(),
        events: new SilentEventPort(),
        capflow: { mode: 'shadow', policyPath },
      });
    const config = buildWith('capflow-policy.json');
    assert.equal(config.capflow?.policyPath, policy, '相对策略路径按工作区根解析');
    assert.ok(config.capflowAssessor !== undefined, '解析后的路径必须能真正加载策略');
    assert.throws(() => buildWith('../escape.json'), /capflow\.policyPath/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
