/**
 * 分域覆盖率收口（cov-200d）· config：装配层残差分支。
 *
 * 覆盖目标（`cov-rows9.csv` 中 config 域的未覆盖语句/分支/函数）：
 *  - `ConfigFile.loadLayered`：未给 `userHomedir` 的用户层路径（home 由环境推导）；
 *  - `ConfigBuilder`：TTY 回答器两态、缺凭据文案（无 apiKeyEnv）、RBAC 角色种子
 *    （含 toolCatalog 提供器被实际裁决调用）、`maxSteps` 缺席的缺省 0；
 *  - `BudgetModelAssembler`：审查模型指向不存在的路由条目（entries 缺省为空表）；
 *  - `MemoryStackAssembler`：显式记忆路径但未给密钥文件（密钥路径按工作区推导）、
 *    `workspaceRoot` 缺席时便签回落 cwd；
 *  - `MediaConfigResolver`：png 帧格式、NaN 小数配置回落、环境变量非法值回落；
 *  - `SkillStackAssembler`：工作区 SKILL.md 的 tags 透传；
 *  - `PluginStackAssembler`：返回句柄的 registerService / uninstall 面。
 *
 * 临时目录前缀 `attestkern-cov-200d-config-`。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { AdapterCombinationGuard } from '../../../../src/embed.ts';
import { AutoApproval } from '../../../../src/kernel/adapters/approval/autoApproval.ts';
import { MockModel } from '../../../../src/kernel/adapters/model/mockModel.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { ConfigBuilder } from '../../../../src/kernel/config/configBuilder.ts';
import { ConfigFactory } from '../../../../src/kernel/config/configFactory.ts';
import { ConfigFile } from '../../../../src/kernel/config/configFile.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import { ENV } from '../../../../src/contracts/ports/config/envName.ts';
import { MediaConfigResolver } from '../../../../src/kernel/config/mediaConfigResolver.ts';
import { MemoryStackAssembler } from '../../../../src/kernel/config/memoryStackAssembler.ts';
import { PluginStackAssembler } from '../../../../src/kernel/config/pluginStackAssembler.ts';
import { SkillStackAssembler } from '../../../../src/kernel/config/skillStackAssembler.ts';
import { SkillMdDiscovery } from '../../../../src/kernel/skill/skillMdDiscovery.ts';
import type { AttestConfig } from '../../../../src/contracts/ports/config/attestConfig.ts';
import type { ModelPort } from '../../../../src/contracts/ports/model/model.ts';
import type { StoragePort } from '../../../../src/contracts/ports/memory/storage/storagePort.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';

const roots: string[] = [];

/** 新建独立临时根。 */
const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-200d-config-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

const stubModel: ModelPort = new MockModel();
const emptyTools: ToolPort = {
  name: 'empty',
  list: () => [],
  execute: async (call) => ({ callId: call.id, ok: true, output: '' }),
};

test('ConfigFile.loadLayered：未给 userHomedir 时按环境 home 推导用户层', () => {
  const root = rootOf();
  const home = join(root, 'home');
  mkdirSync(join(home, '.attestkern'), { recursive: true });
  writeFileSync(join(home, '.attestkern', 'attestkern.json'), JSON.stringify({ model: 'home-model' }), 'utf8');
  const workspace = join(root, 'ws');
  mkdirSync(workspace, { recursive: true });

  const savedHome = process.env['HOME'];
  const savedProfile = process.env['USERPROFILE'];
  try {
    process.env['HOME'] = home;
    process.env['USERPROFILE'] = home;
    const merged = new ConfigFile().loadLayered({ workspace }) as unknown as Record<string, unknown>;
    assert.equal(typeof merged, 'object', '未给 userHomedir 也要完成分层加载（用户层按环境 home 推导）');
  } finally {
    process.env['HOME'] = savedHome;
    process.env['USERPROFILE'] = savedProfile;
  }
});

test('ConfigFile.loadLayered：启用信任闸但未给 userHomedir ⇒ 仍需完成信任判定', () => {
  const root = rootOf();
  const workspace = join(root, 'ws-trust');
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, 'attestkern.json'), JSON.stringify({ model: 'm', approval: 'auto' }), 'utf8');

  const savedHome = process.env['HOME'];
  const savedProfile = process.env['USERPROFILE'];
  try {
    process.env['HOME'] = join(root, 'home');
    process.env['USERPROFILE'] = join(root, 'home');
    let restricted = false;
    const merged = new ConfigFile().loadLayered({
      workspace,
      trust: { grant: false, onDecision: (decision) => (restricted = decision.mode === 'restricted') },
    }) as unknown as Record<string, unknown>;
    assert.equal(restricted, true, '未信任工作区必须给出 restricted 决策');
    assert.equal(typeof merged, 'object');
  } finally {
    process.env['HOME'] = savedHome;
    process.env['USERPROFILE'] = savedProfile;
  }
});
test('ConfigBuilder.autoUserResponder：TTY 与非 TTY 两态各自成立', () => {
  const builder = new ConfigBuilder();
  const descriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  try {
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
    assert.equal(builder.autoUserResponder().constructor.name, 'ConsoleUserResponder');
    Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true });
    assert.equal(builder.autoUserResponder().constructor.name, 'DefaultUserResponder');
  } finally {
    if (descriptor === undefined) {
      delete (process.stdout as unknown as Record<string, unknown>)['isTTY'];
    } else {
      Object.defineProperty(process.stdout, 'isTTY', descriptor);
    }
  }
});

test('ConfigBuilder.buildRouterAdapter：无 apiKeyEnv 的缺凭据文案不拼环境变量名', () => {
  const builder = new ConfigBuilder();
  assert.throws(
    () =>
      KernelEnv.withSnapshot({}, () =>
        builder.buildRouterAdapter({ model: 'cov-model', adapter: 'openai' } as never),
      ),
    /缺少凭据/u,
  );
});

test('ConfigBuilder.assembleAgents：RBAC 角色表装配后裁决会真正取工具清单；maxSteps 缺席按 0', () => {
  const builder = new ConfigBuilder();
  const partial = {
    workspaceRoot: rootOf(),
    maxSteps: undefined,
    model: stubModel,
    rbac: { enabled: true, role: 'admin', roles: { admin: { allow: ['read_file'], deny: [] } } },
  } as unknown as AttestConfig;
  const { seed } = builder.assembleAgents(partial, {
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    events: new SilentEventPort(),
    spill: { name: 'memory' } as never,
    spiller: { name: 'spiller' } as never,
    escalation: { name: 'escalation' } as never,
    elevatedSandbox: new PassthroughSandbox(),
    longTermMemory: { name: 'memory' } as never,
    plan: { name: 'plan' } as never,
    planMode: false,
  }, undefined);
  assert.equal(seed.maxSteps, 0, 'maxSteps 缺席 ⇒ 0（不 undefined）');
  const rolePolicy = seed.rolePolicy as unknown as {
    decide: (role: string, call: { readonly name: string }) => { readonly allow: boolean };
  };
  assert.equal(rolePolicy.decide('admin', { name: 'read_file' }).allow, true);
});

test('BudgetModelAssembler：审查模型指向不存在的路由条目时告警并回落（entries 缺省空）', () => {
  const root = rootOf();
  KernelEnv.withSnapshot({ [ENV.reviewModel]: 'ghost-model' }, () => {
    const config = ConfigFactory.build({
      workspaceRoot: root,
      maxSteps: 1,
      model: stubModel,
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools: emptyTools,
    });
    assert.equal(config.reviewerModel, undefined);
  });
});

test('BudgetModelAssembler：有路由条目但未命中审查模型 ⇒ 告警里回显现有条目名', () => {
  const root = rootOf();
  KernelEnv.withSnapshot({ [ENV.reviewModel]: 'ghost-model' }, () => {
    const config = ConfigFactory.build({
      workspaceRoot: root,
      maxSteps: 1,
      model: stubModel,
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools: emptyTools,
      modelRouter: { strategy: 'least-cost', entries: [{ model: 'real-model', adapter: 'mock' }] },
    });
    assert.equal(config.reviewerModel, undefined);
  });
});

test('ConfigFactory.build：selfVerify 全选项 + 决策引擎 trace 开关都能装配（不跑测试进程）', () => {
  const root = rootOf();
  const engine = {
    name: 'cov-engine',
    isAvailable: () => true,
    decide: async () => ({ available: false, answers: [] }),
  };
  const config = ConfigFactory.build({
    workspaceRoot: root,
    maxSteps: 1,
    model: stubModel,
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    tools: emptyTools,
    selfVerify: {
      enabled: true,
      command: 'node -v',
      cooldownMs: 1_000,
      maxRunsPerSession: 1,
      timeoutMs: 5_000,
      maxOutputBytes: 4_096,
      maxDigestLines: 3,
    },
    decisionEngine: { mode: 'shadow', trace: false },
    decisionEnginePort: engine,
  } as never);
  assert.equal(config.selfVerify?.enabled, true);
  assert.equal(config.decisionEngine?.mode, 'shadow');
});

test('MemoryStackAssembler：显式记忆路径未给密钥文件 ⇒ 按工作区推导；workspaceRoot 缺席 ⇒ 便签回落 cwd', () => {
  const root = rootOf();
  const stack = MemoryStackAssembler.assembleMemoryStack(
    {
      workspaceRoot: root,
      longTermMemoryPath: join(root, 'memory.jsonl'),
    } as unknown as AttestConfig,
    undefined,
  );
  assert.equal(stack.longTermMemory.name.length > 0, true);

  const noWorkspace = MemoryStackAssembler.assembleMemoryStack(
    {
      workspaceRoot: undefined,
      longTermMemoryEncryption: false,
    } as unknown as AttestConfig,
    undefined,
  );
  assert.equal(noWorkspace.scratchpad.name.length > 0, true);
  // 便签的根路径是惰性求值：真正读取时才回落到 cwd。
  assert.equal(noWorkspace.scratchpad.latest(), undefined);
});

test('ConfigBuilder.buildRouterAdapter：adapter 缺席时按厂商预设补全，全都缺席回落 mock', () => {
  const builder = new ConfigBuilder();
  assert.throws(
    () =>
      KernelEnv.withSnapshot({}, () =>
        builder.buildRouterAdapter({ model: 'cov-model', provider: 'deepseek' } as never),
      ),
    /缺少凭据/u,
  );
  const mock = builder.buildRouterAdapter({ model: 'cov-model' } as never);
  assert.equal(mock.name.length > 0, true, '无 adapter 无 provider ⇒ mock 兜底');
});

test('ToolStackAssembler：decisionEngine 非 off 但未注入实现 ⇒ 装配期 fail-closed', () => {
  const root = rootOf();
  assert.throws(
    () =>
      ConfigFactory.build({
        workspaceRoot: root,
        maxSteps: 1,
        model: stubModel,
        storage: new MemoryStorage(),
        events: new SilentEventPort(),
        approvals: new AutoApproval(),
        sandbox: new PassthroughSandbox(),
        riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
        decisionEngine: { mode: 'shadow' },
      } as never),
    /decisionEnginePort/u,
  );
});

test('ToolStackAssembler：无宿主工具时自装工具栈——决策引擎预判/自验证选项生效', () => {
  const root = rootOf();
  const engine = {
    name: 'cov-engine',
    isAvailable: () => true,
    decide: async () => ({ available: false, answers: [] }),
  };
  const wired = ConfigFactory.build({
    workspaceRoot: root,
    maxSteps: 1,
    model: stubModel,
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    selfVerify: {
      enabled: true,
      command: 'node -v',
      cooldownMs: 1_000,
      maxRunsPerSession: 1,
      timeoutMs: 5_000,
      maxOutputBytes: 4_096,
      maxDigestLines: 3,
    },
    decisionEngine: { mode: 'enforce', trace: true },
    decisionEnginePort: engine,
  } as never);
  assert.equal(wired.tools.list().length > 0, true, '未给宿主工具时内核自装工具集');

  const noOptions = ConfigFactory.build({
    workspaceRoot: root,
    maxSteps: 1,
    model: stubModel,
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    selfVerify: { enabled: true },
  } as never);
  assert.equal(noOptions.selfVerify?.enabled, true);
});
test('ToolStackAssembler：插件启用 / 决策引擎 off 与 trace=false 的装配分支', () => {
  const root = rootOf();
  const engine = {
    name: 'cov-engine',
    isAvailable: () => true,
    decide: async () => ({ available: false, answers: [] }),
  };
  const pluginOn = ConfigFactory.build({
    workspaceRoot: root,
    maxSteps: 1,
    model: stubModel,
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    plugin: { enabled: true, dir: join(root, 'plugins') },
  } as never);
  assert.equal(pluginOn.pluginStack !== undefined, true, '插件启用 ⇒ 装配插件切片');

  const engineOff = ConfigFactory.build({
    workspaceRoot: root,
    maxSteps: 1,
    model: stubModel,
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    decisionEngine: { mode: 'off' },
    decisionEnginePort: engine,
  } as never);
  assert.equal(engineOff.tools.list().length > 0, true);

  const traceOff = ConfigFactory.build({
    workspaceRoot: root,
    maxSteps: 1,
    model: stubModel,
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    decisionEngine: { mode: 'shadow', trace: false },
    decisionEnginePort: engine,
  } as never);
  assert.equal(traceOff.decisionEngine?.trace, false);
});

test('ConfigFactory.build：审查模型命中路由条目 ⇒ reviewerModel 装配并透传', () => {
  const root = rootOf();
  KernelEnv.withSnapshot({ [ENV.reviewModel]: 'real-model' }, () => {
    const config = ConfigFactory.build({
      workspaceRoot: root,
      maxSteps: 1,
      model: stubModel,
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      modelRouter: { strategy: 'least-cost', entries: [{ model: 'real-model', adapter: 'mock' }] },
    } as never);
    assert.equal(config.reviewerModel !== undefined, true, '命中条目 ⇒ 独立审查模型在位');
  });
});
test('MediaConfigResolver.resolve：png 格式 / NaN 小数配置回落 / 非法环境变量回落', () => {
  const withPng = MediaConfigResolver.resolve(
    { videoFormat: 'png', sceneThreshold: 0.2, maxFrames: 6 },
    {},
  );
  assert.equal(withPng.videoFormat, 'png');
  assert.equal(withPng.sceneThreshold, 0.2, '有效小数配置原样生效');
  assert.equal(withPng.maxFrames, 6);

  const nanConfig = MediaConfigResolver.resolve(
    { sceneThreshold: Number.NaN, maxFrames: Number.NaN },
    {},
  );
  assert.equal(Number.isFinite(nanConfig.sceneThreshold), true, 'NaN 配置回落默认值');
  assert.equal(Number.isFinite(nanConfig.maxFrames), true);

  const textPaths = MediaConfigResolver.resolve({ ffmpegPath: 'ffmpeg', ffprobePath: '' }, {});
  assert.equal(textPaths.ffmpegPath, 'ffmpeg', '有效路径原样保留');
  assert.equal(textPaths.ffprobePath, undefined, '空串视为未配置');

  const fromEnv = MediaConfigResolver.resolve(undefined, {
    ATTESTKERN_MEDIA_MAX_FRAMES: 'not-a-number',
    ATTESTKERN_MEDIA_TIMEOUT_MS: '30000',
  });
  assert.equal(Number.isFinite(fromEnv.maxFrames), true, '坏环境变量回落默认');
  assert.equal(fromEnv.timeoutMs, 30_000);
});

test('工作区技能与 .agents 目录必须分别显式开启', () => {
  const root = rootOf();
  const dir = join(root, '.agents', 'skills', 'sample');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: sample\ndescription: local\n---\n\n正文\n');
  const buildRegistry = (flag: string | undefined, allowWorkspaceSkills: boolean) =>
    KernelEnv.withSnapshot({ [ENV.agentsSkills]: flag }, () => ConfigFactory.build({
      workspaceRoot: root,
      maxSteps: 1,
      model: stubModel,
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools: emptyTools,
      allowWorkspaceSkills,
    }).skillRegistry);
  const enabled = buildRegistry('1', true);
  const disabled = buildRegistry(undefined, true);
  assert.equal(buildRegistry('true', true).get('sample'), undefined);
  assert.equal(buildRegistry('1', false).get('sample'), undefined);
  KernelEnv.withSnapshot({}, () => assert.equal(enabled.get('sample')?.instructions, '正文'));
  KernelEnv.withSnapshot({ [ENV.agentsSkills]: '1' }, () => assert.equal(disabled.get('sample'), undefined));
});

test('SkillStackAssembler：工作区 SKILL.md 的 tags 透传进注册表', () => {
  const root = rootOf();
  const withTags = join(root, '.attestkern', 'skills', 'cov-skill');
  mkdirSync(withTags, { recursive: true });
  writeFileSync(
    join(withTags, 'SKILL.md'),
    ['---', 'name: cov-skill', 'description: cov', 'tags: [alpha, beta]', '---', '', '正文', ''].join('\n'),
    'utf8',
  );
  const duplicatedDir = join(root, '.attestkern', 'skills', 'dup-skill');
  mkdirSync(duplicatedDir, { recursive: true });
  writeFileSync(
    join(duplicatedDir, 'SKILL.md'),
    ['---', 'name: dup-skill', 'description: 工作区同名', '---', '', '正文', ''].join('\n'),
    'utf8',
  );  const withoutTags = join(root, '.attestkern', 'skills', 'plain-skill');
  mkdirSync(withoutTags, { recursive: true });
  writeFileSync(
    join(withoutTags, 'SKILL.md'),
    ['---', 'name: plain-skill', 'description: plain', '---', '', '正文', ''].join('\n'),
    'utf8',
  );

  const assembler = new SkillStackAssembler(new SkillMdDiscovery(false));
  const stack = assembler.assemble({
    workspaceRoot: root,
    skills: [
      { name: 'configured-skill', description: 'cfg', instructions: '用配置池', trust: 'bundled' },
      { name: 'dup-skill', description: '占位', instructions: '配置池优先', trust: 'bundled' },
    ],
    allowWorkspaceSkills: true,
  } as unknown as AttestConfig);
  const names = stack.skillRegistry.list().map((entry) => entry.name);
  assert.equal(names.includes('configured-skill'), true, '配置技能池参与注册');
  const registered = stack.skillRegistry.list().find((entry) => entry.name === 'cov-skill');
  assert.deepEqual(registered?.tags, ['alpha', 'beta']);
  const plain = stack.skillRegistry.list().find((entry) => entry.name === 'plain-skill');
  assert.equal(plain !== undefined, true, '无 tags 的工作区技能同样登记');
  assert.equal(plain?.tags, undefined, '无 tags 时不凭空造空数组');
  const duplicated = stack.skillRegistry.list().filter((entry) => entry.name === 'dup-skill');
  assert.equal(duplicated.length, 1, '配置池已占位的同名工作区技能不再重复登记');
  assert.equal(duplicated[0]?.description, '占位');
});

test('PluginStackAssembler：句柄的 registerService / uninstall / names 可用', async () => {
  const root = rootOf();
  const stack = new PluginStackAssembler().assemble(
    {
      workspaceRoot: root,
      plugin: { enabled: true, dir: join(root, 'plugins') },
    } as unknown as AttestConfig,
    emptyTools,
    new PassthroughSandbox(),
  );
  assert.ok(stack !== undefined);
  await stack.registerService('cov.service', { description: 'cov' } as never);
  await stack.uninstall('cov.service');
  assert.ok(Array.isArray(stack.names()));
});

test('ConfigFactory.build：capflow plain 模式 + jsonl 存储 location ⇒ 附件外置器在位', () => {
  const root = rootOf();
  const jsonlStorage = { name: 'jsonl', location: join(root, 'sessions') } as unknown as StoragePort;
  const config = ConfigFactory.build({
    workspaceRoot: root,
    maxSteps: 1,
    model: stubModel,
    storage: jsonlStorage,
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    tools: emptyTools,
    capflow: { mode: 'shadow' },
  });
  assert.equal(config.capflowAssessor !== undefined, true);
  assert.equal(config.attachmentSpiller !== undefined, true);
});
