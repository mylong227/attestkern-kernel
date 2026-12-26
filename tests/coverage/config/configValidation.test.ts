/**
 * 域 B 覆盖补测：`ConfigValidation`（`config/configError/configValidation.ts`）。
 *
 * 只测**可观察行为**：归一化/未知键自愈/技能归一化/多层合并/env 层/bundle 补丁层/
 * mcpServers 与 modelRouter 的 fail-closed 分支。不复制实现细节，不写假断言。
 *
 * 隔离：bundle 补丁层与 env 层全部在临时目录与注入 env 里跑（前缀 `attestkern-cov-b-`），
 * 不触碰真实 home / 真实 `process.env`。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { KernelEnv } from '../../../src/kernel/config/kernelEnv.ts';
import { ConfigError } from '../../../src/kernel/config/configError.ts';
import { McpServerConfigValidator } from '../../../src/kernel/config/mcpServerConfigValidator.ts';
import { ConfigValidation } from '../../../src/kernel/config/configError/configValidation.ts';
import type { FileConfig } from '../../../src/kernel/config/configFile.ts';

/** 临时根目录（每个用例独立创建，`attestkern-cov-b-` 前缀明确归属）。 */
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'attestkern-cov-b-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** 把任意字面量当作分层配置（只测运行时校验，不做类型伪装）。 */
const asConfig = (raw: Record<string, unknown>): FileConfig => raw as unknown as FileConfig;

/** 断言抛出 `ConfigError` 且消息含 `needle`。 */
const assertConfigError = (run: () => void, needle: string): void => {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof ConfigError, `应抛 ConfigError，实际 ${String(error)}`);
    assert.ok(
      error.message.includes(needle),
      `错误消息应含「${needle}」，实际：${error.message}`,
    );
    return true;
  });
};

// ---------------------------------------------------------------------------
// normalizeConfig / 未知键自愈
// ---------------------------------------------------------------------------

test('normalizeConfig：空对象合法，规范键归一往返，旧别名 fail-closed', () => {
  assert.deepEqual(ConfigValidation.normalizeConfig({}), {});
  assert.deepEqual(
    ConfigValidation.normalizeConfig({ maxSteps: 7, baseUrl: 'https://x/v1' }),
    { maxSteps: 7, baseUrl: 'https://x/v1' },
  );
  assertConfigError(() => ConfigValidation.normalizeConfig({ max_steps: 7 }), '未知配置项');
  assertConfigError(() => ConfigValidation.normalizeConfig({ base_url: 'https://x/v1' }), '未知配置项');
});

test('normalizeConfig：值为 undefined 的键被丢弃（不当作非法值）', () => {
  assert.deepEqual(ConfigValidation.normalizeConfig({ model: undefined }), {});
});

test('normalizeConfig：未知键 fail-closed，报错点名非法键并给出合法键出口', () => {
  assertConfigError(() => ConfigValidation.normalizeConfig({ model: 'm', nope: 1 }), '未知配置项');
});

test('normalizeConfig：拼错键给出 did-you-mean 建议（编辑距离 ≤2）', () => {
  assertConfigError(
    () => ConfigValidation.normalizeConfig({ maxStep: 3 }),
    '想写的是「maxSteps」吗',
  );
});

test('normalizeConfig：无近似键时不给建议（避免误导），但合法键清单仍有界可查', () => {
  assert.throws(
    () => ConfigValidation.normalizeConfig({ zzzzzzzzzzzzzz: 1 }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.equal(error.message.includes('想写的是'), false, '不该给出无关建议');
      assert.ok(error.message.includes('机读完整清单：ConfigValidation.knownConfigKeys()'));
      assert.ok(error.message.includes('共 '), '应给出键总数');
      return true;
    },
  );
});

test('knownConfigKeys / knownKeys：升序拷贝，调用方改不动清单', () => {
  const keys = ConfigValidation.knownConfigKeys();
  assert.deepEqual(keys, [...keys].sort());
  assert.deepEqual(ConfigValidation.knownKeys(), keys);
  keys.push('hacked');
  assert.equal(ConfigValidation.knownConfigKeys().includes('hacked'), false);
});

// ---------------------------------------------------------------------------
// validateConfig 字段族（枚举 / 字符串 / 数字 / 布尔）
// ---------------------------------------------------------------------------

test('validateConfig：枚举越界、类型不符、非正数、比例越界、布尔错全部 fail-closed', () => {
  assertConfigError(() => ConfigValidation.validateConfig(asConfig({ approval: 'nope' })), 'approval');
  assertConfigError(() => ConfigValidation.validateConfig(asConfig({ model: 5 })), 'model');
  assertConfigError(() => ConfigValidation.validateConfig(asConfig({ maxSteps: -1 })), 'maxSteps');
  assertConfigError(
    () => ConfigValidation.validateConfig(asConfig({ costBudgetSoftRatio: 1.5 })),
    '(0,1]',
  );
  assertConfigError(
    () => ConfigValidation.validateConfig(asConfig({ longTermMemoryEncryption: 'yes' })),
    'longTermMemoryEncryption',
  );
  assertConfigError(
    () => ConfigValidation.validateConfig(asConfig({ costBudgetUsd: 0 })),
    'costBudgetUsd',
  );
});

test('validateConfig：maxSteps=0 是合法语义（不限步数）', () => {
  assert.doesNotThrow(() => ConfigValidation.validateConfig(asConfig({ maxSteps: 0 })));
});

// ---------------------------------------------------------------------------
// evolutionRlvr / longTermMemoryKeyFile（此前任意类型都能通过）
// ---------------------------------------------------------------------------

test('validateConfig：evolutionRlvr 完整合法形状通过（对象/布尔/正整数/非负数值/非空字符串）', () => {
  assert.doesNotThrow(() =>
    ConfigValidation.validateConfig(
      asConfig({
        evolutionRlvr: {
          enabled: true,
          maxCandidates: 12,
          samplesPerPrompt: 8,
          minReward: 0,
          verifyCommand: 'node --check %CODE_FILE%',
          verifyCodeFileExtension: '.js',
          minGain: 0.05,
          autoRun: false,
          kernel: true,
          ledgerDir: '.attestkern/evolution',
          archiveMaxPerBucket: 4,
        },
      }),
    ),
  );
});

test('validateConfig：evolutionRlvr 非对象 / 未知键 / 类型与区间错全部 fail-closed', () => {
  assertConfigError(
    () => ConfigValidation.validateConfig(asConfig({ evolutionRlvr: [] })),
    'evolutionRlvr 应为对象',
  );
  assertConfigError(
    () =>
      ConfigValidation.validateConfig(
        asConfig({ evolutionRlvr: { enablede: true } }),
      ),
    'evolutionRlvr 含未知配置项 "enablede"',
  );
  assertConfigError(
    () =>
      ConfigValidation.validateConfig(
        asConfig({ evolutionRlvr: { enabled: 'yes' } }),
      ),
    'evolutionRlvr.enabled 必须是布尔值',
  );
  assertConfigError(
    () =>
      ConfigValidation.validateConfig(
        asConfig({ evolutionRlvr: { maxCandidates: 1.5 } }),
      ),
    'evolutionRlvr.maxCandidates 必须是正整数',
  );
  assertConfigError(
    () =>
      ConfigValidation.validateConfig(
        asConfig({ evolutionRlvr: { minGain: -0.1 } }),
      ),
    'evolutionRlvr.minGain 必须是非负数值',
  );
  assertConfigError(
    () =>
      ConfigValidation.validateConfig(
        asConfig({ evolutionRlvr: { verifyCommand: '   ' } }),
      ),
    'evolutionRlvr.verifyCommand 必须是非空字符串',
  );
});

test('validateConfig：longTermMemoryKeyFile 非空字符串通过，非字符串/空串 fail-closed', () => {
  assert.doesNotThrow(() =>
    ConfigValidation.validateConfig(asConfig({ longTermMemoryKeyFile: '/k/memory.key' })),
  );
  assertConfigError(
    () => ConfigValidation.validateConfig(asConfig({ longTermMemoryKeyFile: 42 })),
    'longTermMemoryKeyFile',
  );
  assertConfigError(
    () => ConfigValidation.validateConfig(asConfig({ longTermMemoryKeyFile: '   ' })),
    'longTermMemoryKeyFile" 必须是非空字符串',
  );
});

test('validateConfig：空配置通过（所有校验器都允许未声明）', () => {
  assert.doesNotThrow(() => ConfigValidation.validateConfig(asConfig({})));
});

// ---------------------------------------------------------------------------
// skills
// ---------------------------------------------------------------------------

test('validateSkills：未声明不动；声明后写回归一化结果（裁剪 + 丢弃运行时字段 + 保留可选字段）', () => {
  const cfg = asConfig({});
  ConfigValidation.validateSkills(cfg);
  assert.equal('skills' in cfg, false);

  const written = asConfig({
    skills: [
      {
        name: ' a ',
        description: 'd',
        instructions: 'i',
        tags: ['t1'],
        resources: ['r1'],
        exclusive: true,
        origin: 'emergent',
      },
    ],
  });
  ConfigValidation.validateSkills(written);
  assert.deepEqual((written as unknown as Record<string, unknown>)['skills'], [
    {
      name: ' a ',
      description: 'd',
      instructions: 'i',
      tags: ['t1'],
      resources: ['r1'],
      exclusive: true,
    },
  ]);
});

test('validateSkills：非数组 / 条目非对象 / 字段缺失 / 重名 全部 fail-closed', () => {
  assertConfigError(
    () => ConfigValidation.validateSkills(asConfig({ skills: {} })),
    'skills 必须是数组',
  );
  assertConfigError(() => ConfigValidation.validateSkills(asConfig({ skills: ['x'] })), '必须是对象');
  assertConfigError(
    () => ConfigValidation.validateSkills(asConfig({ skills: [{ name: 'a' }] })),
    '.description 必须是非空字符串',
  );
  assertConfigError(
    () =>
      ConfigValidation.validateSkills(
        asConfig({
          skills: [
            { name: 'a', description: 'd', instructions: 'i' },
            { name: 'a', description: 'd2', instructions: 'i2' },
          ],
        }),
      ),
    '技能重名',
  );
});

test('validateSkills：exclusive 非布尔 / tags 非字符串数组 fail-closed', () => {
  assertConfigError(
    () =>
      ConfigValidation.validateSkills(
        asConfig({ skills: [{ name: 'a', description: 'd', instructions: 'i', exclusive: 'yes' }] }),
      ),
    'exclusive 必须是布尔值',
  );
  assertConfigError(
    () =>
      ConfigValidation.validateSkills(
        asConfig({ skills: [{ name: 'a', description: 'd', instructions: 'i', tags: [1] }] }),
      ),
    'tags 必须是字符串数组',
  );
});

// ---------------------------------------------------------------------------
// normalizeSkillEntries（CLI `--skills` 与文件共用同一份规则）
// ---------------------------------------------------------------------------

test('normalizeSkillEntries：undefined 得空表；直接数组与 {skills:[...]} 两种入参同解', () => {
  assert.deepEqual(ConfigValidation.normalizeSkillEntries(undefined, 'x'), []);
  const list = [{ name: 'n', description: 'd', instructions: 'i' }];
  assert.deepEqual(ConfigValidation.normalizeSkillEntries(list, 'x'), list);
  assert.deepEqual(ConfigValidation.normalizeSkillEntries({ skills: list }, 'x'), list);
});

test('normalizeSkillEntries：非数组对象（无 skills 键）按非法入参拒绝', () => {
  assertConfigError(
    () => ConfigValidation.normalizeSkillEntries({ other: 1 }, '--skills a.json'),
    'skills 必须是数组',
  );
  assertConfigError(
    () => ConfigValidation.normalizeSkillEntries({ skills: 3 }, '--skills a.json'),
    'skills 必须是数组',
  );
});

test('normalizeSkillEntries：resources 非字符串数组 fail-closed', () => {
  assertConfigError(
    () =>
      ConfigValidation.normalizeSkillEntries(
        [{ name: 'n', description: 'd', instructions: 'i', resources: 'r' }],
        'x',
      ),
    'resources 必须是字符串数组',
  );
});

// ---------------------------------------------------------------------------
// mcpServers
// ---------------------------------------------------------------------------

test('validateMcpServers：未声明通过；合法 stdio / 远端 http 两种形态均通过', () => {
  assert.doesNotThrow(() => McpServerConfigValidator.validate(asConfig({})));
  assert.doesNotThrow(() =>
    McpServerConfigValidator.validate(
      asConfig({
        mcpServers: [
          { name: 'local', command: 'node', args: ['a'], env: { K: 'v' }, cwd: '/tmp' },
          { name: 'remote', url: 'https://gw.internal/mcp', headers: { A: 'b' } },
        ],
      }),
    ),
  );
});

test('validateMcpServers：结构/形状错误逐个 fail-closed', () => {
  assertConfigError(
    () => McpServerConfigValidator.validate(asConfig({ mcpServers: {} })),
    'mcpServers 应为数组',
  );
  assertConfigError(
    () => McpServerConfigValidator.validate(asConfig({ mcpServers: [null] })),
    '需为对象',
  );
  assertConfigError(
    () => McpServerConfigValidator.validate(asConfig({ mcpServers: [{}] })),
    '需含字符串 name',
  );
  assertConfigError(
    () =>
      McpServerConfigValidator.validate(
        asConfig({ mcpServers: [{ name: 'a', command: 'node', typo: 1 }] }),
      ),
    '含未知键 "typo"',
  );
});

test('validateMcpServers：env / cwd 形状与形态归属 fail-closed', () => {
  assertConfigError(
    () =>
      McpServerConfigValidator.validate(
        asConfig({ mcpServers: [{ name: 'a', command: 'node', env: { K: 1 } }] }),
      ),
    '.env 必须是字符串键值对象',
  );
  assertConfigError(
    () =>
      McpServerConfigValidator.validate(
        asConfig({ mcpServers: [{ name: 'a', command: 'node', env: [] }] }),
      ),
    '.env 必须是字符串键值对象',
  );
  assertConfigError(
    () =>
      McpServerConfigValidator.validate(
        asConfig({ mcpServers: [{ name: 'a', command: 'node', cwd: '' }] }),
      ),
    '.cwd 必须是非空字符串',
  );
  assertConfigError(
    () =>
      McpServerConfigValidator.validate(
        asConfig({ mcpServers: [{ name: 'a', url: 'https://x/mcp', env: { K: 'v' } }] }),
      ),
    '仅适用于本地 command 形态',
  );
});

test('validateMcpServers：command/url 二选一，且 headers/auth 不适用于 stdio', () => {
  assertConfigError(
    () =>
      McpServerConfigValidator.validate(
        asConfig({ mcpServers: [{ name: 'a', command: 'node', url: 'https://x/mcp' }] }),
      ),
    '需二选一',
  );
  assertConfigError(
    () => McpServerConfigValidator.validate(asConfig({ mcpServers: [{ name: 'a' }] })),
    '需二选一',
  );
  assertConfigError(
    () =>
      McpServerConfigValidator.validate(
        asConfig({ mcpServers: [{ name: 'a', command: 'node', headers: { A: 'b' } }] }),
      ),
    'headers/auth 仅适用于远端 url 形态',
  );
  assertConfigError(
    () =>
      McpServerConfigValidator.validate(
        asConfig({ mcpServers: [{ name: 'a', command: 'node', auth: { type: 'none' } }] }),
      ),
    'headers/auth 仅适用于远端 url 形态',
  );
});

test('validateMcpServers：headers 形状错误与 auth 段错误 fail-closed', () => {
  assertConfigError(
    () =>
      McpServerConfigValidator.validate(
        asConfig({ mcpServers: [{ name: 'a', url: 'https://x/mcp', headers: { A: 1 } }] }),
      ),
    '.headers 必须是字符串键值对象',
  );
  assertConfigError(
    () =>
      McpServerConfigValidator.validate(
        asConfig({ mcpServers: [{ name: 'a', url: 'https://x/mcp', headers: null }] }),
      ),
    '.headers 必须是字符串键值对象',
  );
  assertConfigError(
    () =>
      McpServerConfigValidator.validate(
        asConfig({ mcpServers: [{ name: 'a', url: 'https://x/mcp', auth: { type: 'basic' } }] }),
      ),
    'type 必须是 none/bearer/oauth',
  );
});

// ---------------------------------------------------------------------------
// workspaces / providerKeys / modelRouter
// ---------------------------------------------------------------------------

test('validateWorkspaces：未声明通过；空串/非数组 fail-closed', () => {
  assert.doesNotThrow(() => ConfigValidation.validateWorkspaces(asConfig({})));
  assert.doesNotThrow(() => ConfigValidation.validateWorkspaces(asConfig({ workspaces: ['/w'] })));
  assertConfigError(
    () => ConfigValidation.validateWorkspaces(asConfig({ workspaces: 'x' })),
    '需为非空字符串数组',
  );
  assertConfigError(
    () => ConfigValidation.validateWorkspaces(asConfig({ workspaces: ['  '] })),
    '需为非空字符串数组',
  );
});

test('validateProviderKeys：未声明通过；非对象/数组/空串值 fail-closed', () => {
  assert.doesNotThrow(() => ConfigValidation.validateProviderKeys(asConfig({})));
  assert.doesNotThrow(() =>
    ConfigValidation.validateProviderKeys(
      asConfig({ providerKeys: { deepseek: 'k' }, providerKeysDpapi: { deepseek: 'c' } }),
    ),
  );
  assertConfigError(
    () => ConfigValidation.validateProviderKeys(asConfig({ providerKeys: [] })),
    '应为「厂商标识 → Key」对象',
  );
  assertConfigError(
    () => ConfigValidation.validateProviderKeys(asConfig({ providerKeysDpapi: { x: '' } })),
    '应为非空字符串',
  );
});

test('validateModelRouter：壳形状错误 fail-closed', () => {
  assert.doesNotThrow(() => ConfigValidation.validateModelRouter(asConfig({})));
  assertConfigError(
    () => ConfigValidation.validateModelRouter(asConfig({ modelRouter: { strategy: 'x' } })),
    '需含字符串 strategy 与数组 entries',
  );
  assertConfigError(
    () => ConfigValidation.validateModelRouter(asConfig({ modelRouter: [] })),
    '需含字符串 strategy 与数组 entries',
  );
});

test('validateModelRouter：条目级错误 fail-closed（model / 字符串字段 / baseUrl）', () => {
  const routerOf = (entries: unknown): FileConfig =>
    asConfig({ modelRouter: { strategy: 'first', entries } });
  assertConfigError(
    () => ConfigValidation.validateModelRouter(routerOf([null])),
    '必须是对象',
  );
  assertConfigError(
    () => ConfigValidation.validateModelRouter(routerOf([{}])),
    '.model 必须是非空字符串',
  );
  assertConfigError(
    () => ConfigValidation.validateModelRouter(routerOf([{ model: 'm', adapter: '' }])),
    '.adapter 必须是非空字符串',
  );
  assertConfigError(
    () => ConfigValidation.validateModelRouter(routerOf([{ model: 'm', baseUrl: 'ftp://x' }])),
    '.baseUrl 必须是 http(s) 地址',
  );
  assertConfigError(
    () =>
      ConfigValidation.validateModelRouter(
        routerOf([{ model: 'm', baseUrl: 'https://x/v1', provider: '  ' }]),
      ),
    '.provider 必须是非空字符串',
  );
});

test('validateModelRouter：条目/顶层未知键与 pricing/maxContextTokens 形态 fail-closed（2026-12-12 CR4）', () => {
  const routerOf = (entries: unknown): FileConfig =>
    asConfig({ modelRouter: { strategy: 'first', entries } });
  assertConfigError(
    () => ConfigValidation.validateModelRouter(routerOf([{ model: 'm', adaptr: 'openai' }])),
    '含未知键 "adaptr"',
  );
  assertConfigError(
    () =>
      ConfigValidation.validateModelRouter(
        asConfig({ modelRouter: { strategy: 'first', entries: [], entires: [] } }),
      ),
    'modelRouter 含未知键 "entires"',
  );
  assertConfigError(
    () => ConfigValidation.validateModelRouter(routerOf([{ model: 'm', pricing: [] }])),
    '.pricing 必须是对象',
  );
  assertConfigError(
    () => ConfigValidation.validateModelRouter(routerOf([{ model: 'm', maxContextTokens: 0 }])),
    '.maxContextTokens 必须是正整数',
  );
  assert.doesNotThrow(() =>
    ConfigValidation.validateModelRouter(
      routerOf([{ model: 'm', adapter: 'openai', pricing: { inputPer1M: 1, outputPer1M: 2 }, maxContextTokens: 128000 }]),
    ),
  );
});

test('validateModelRouter：roles 映射形状与空值 fail-closed', () => {
  assertConfigError(
    () =>
      ConfigValidation.validateModelRouter(
        asConfig({ modelRouter: { strategy: 'first', entries: [], roles: [] } }),
      ),
    'roles 必须是「角色 → 模型名」对象',
  );
  assertConfigError(
    () =>
      ConfigValidation.validateModelRouter(
        asConfig({ modelRouter: { strategy: 'first', entries: [], roles: { main: '' } } }),
      ),
    'roles["main"] 必须是非空字符串',
  );
});

test('validateModelRouter：完整合法配置通过', () => {
  assert.doesNotThrow(() =>
    ConfigValidation.validateModelRouter(
      asConfig({
        modelRouter: {
          strategy: 'cost-first',
          entries: [{ model: 'm', adapter: 'openai', provider: 'p', apiKey: 'k', baseUrl: 'https://x/v1' }],
          roles: { main: 'm' },
        },
      }),
    ),
  );
});

// ---------------------------------------------------------------------------
// 跨字段：提权沙箱不得弱于基础沙箱
// ---------------------------------------------------------------------------

test('validateSandboxEscalation：两档都声明且提权更弱 ⇒ 拒绝', () => {
  assertConfigError(
    () =>
      ConfigValidation.validateSandboxEscalation(
        asConfig({ sandbox: 'restricted', elevatedSandbox: 'passthrough' }),
      ),
    '提权后反而更宽松',
  );
});

test('validateSandboxEscalation：只声明一档 / 未知名 / 提权不更弱 ⇒ 不臆断放行', () => {
  assert.doesNotThrow(() =>
    ConfigValidation.validateSandboxEscalation(asConfig({ sandbox: 'restricted' })),
  );
  assert.doesNotThrow(() =>
    ConfigValidation.validateSandboxEscalation(
      asConfig({ sandbox: 'unknown-tier', elevatedSandbox: 'passthrough' }),
    ),
  );
  assert.doesNotThrow(() =>
    ConfigValidation.validateSandboxEscalation(
      asConfig({ sandbox: 'policy', elevatedSandbox: 'restricted' }),
    ),
  );
});

// ---------------------------------------------------------------------------
// mergeConfigs（逐子键递归合并 + 合并产物复验）
// ---------------------------------------------------------------------------

test('mergeConfigs：嵌套段逐子键合并，数组整体替换，undefined 层跳过', () => {
  const merged = ConfigValidation.mergeConfigs(
    { permission: { defaultDecision: 'ask' } } as unknown as Partial<FileConfig>,
    undefined as unknown as Partial<FileConfig>,
    { permission: { rules: [{ toolName: 'shell', decision: 'deny' }] } } as unknown as Partial<FileConfig>,
    { workspaces: ['/a'] } as unknown as Partial<FileConfig>,
    { workspaces: ['/b'] } as unknown as Partial<FileConfig>,
  ) as unknown as Record<string, unknown>;
  assert.deepEqual(merged['permission'], {
    defaultDecision: 'ask',
    rules: [{ toolName: 'shell', decision: 'deny' }],
  });
  assert.deepEqual(merged['workspaces'], ['/b'], '数组语义是整份替换，不拼接');
});

test('mergeConfigs：层内 undefined 值不覆盖已有值', () => {
  const merged = ConfigValidation.mergeConfigs(
    { model: 'a' } as unknown as Partial<FileConfig>,
    { model: undefined } as unknown as Partial<FileConfig>,
  ) as unknown as Record<string, unknown>;
  assert.equal(merged['model'], 'a');
});

test('mergeConfigs：跨层组合出「提权弱于基础」时在合并产物上拒绝', () => {
  assertConfigError(
    () =>
      ConfigValidation.mergeConfigs(
        { sandbox: 'restricted' } as unknown as Partial<FileConfig>,
        { elevatedSandbox: 'passthrough' } as unknown as Partial<FileConfig>,
      ),
    '提权后反而更宽松',
  );
});

// ---------------------------------------------------------------------------
// readEnvConfig（注入 env，不碰真实 process.env）
// ---------------------------------------------------------------------------

test('readEnvConfig：空 env / 纯空白值都按未设置处理（不把 maxSteps 静默归零）', () => {
  assert.deepEqual(
    KernelEnv.withSnapshot({}, () => ConfigError.readEnvConfig()),
    {},
  );
  assert.deepEqual(
    KernelEnv.withSnapshot({ ATTESTKERN_MAX_STEPS: '   ' }, () =>
      ConfigError.readEnvConfig(),
    ),
    {},
    'ATTESTKERN_MAX_STEPS=" " 必须按未设置处理（旧实现会 Number(" ")=0 ⇒ 步数上限被关掉）',
  );
});

test('readEnvConfig：数字项按十进制解析，文本项原样收下', () => {
  const layer = KernelEnv.withSnapshot(
    { ATTESTKERN_MAX_STEPS: '12', ATTESTKERN_MODEL: 'mock' },
    () => ConfigError.readEnvConfig(),
  ) as unknown as Record<string, unknown>;
  assert.deepEqual(layer, { maxSteps: 12, model: 'mock' });
});

test('readEnvConfig：非十进制字面量（十六进制 / Infinity）fail-closed', () => {
  const read = (value: string): Partial<FileConfig> =>
    KernelEnv.withSnapshot({ ATTESTKERN_MAX_STEPS: value }, () =>
      ConfigError.readEnvConfig(),
    );
  assertConfigError(() => read('0x20'), '不是合法的十进制数字');
  assertConfigError(() => read('Infinity'), '不是合法的十进制数字');
  assertConfigError(() => read('1e999'), '不是合法的十进制数字');
});

// ---------------------------------------------------------------------------
// loadBundlePatchLayer
// ---------------------------------------------------------------------------

test('loadBundlePatchLayer：目录不存在返回空层', () => {
  assert.deepEqual(ConfigError.loadBundlePatchLayer(join(root, 'absent')), {});
});

test('loadBundlePatchLayer：规范键写入补丁层；旧别名/非法键/非字符串键跳过并告警', () => {
  const dir = join(root, '.attestkern', 'bundle-patches');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'a.json'),
    JSON.stringify({
      patches: [
        { key: 'maxSteps', value: 9 },
        { key: 'max_steps', value: 7 },
        { key: 'nopeKey', value: 1 },
        { key: 42, value: 1 },
      ],
    }),
    'utf8',
  );
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const layer = ConfigError.loadBundlePatchLayer(root) as unknown as Record<string, unknown>;
    assert.deepEqual(layer, { maxSteps: 9 }, '规范键补丁生效，旧别名不进入运行配置');
    const told = stderr.mock.calls.map((call) => String(call[0])).join('');
    assert.ok(told.includes('忽略非法配置项: nopeKey'), `告警应点名被跳过的键，实际：${told}`);
    assert.ok(told.includes('原因：'), '告警必须说出为什么被跳过');
  } finally {
    stderr.mockRestore();
  }
});

test('loadBundlePatchLayer：非 JSON 文件跳过并告警，不影响其它补丁', () => {
  const dir = join(root, '.attestkern', 'bundle-patches');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'broken.json'), '{ not json', 'utf8');
  writeFileSync(join(dir, 'notes.txt'), 'ignored', 'utf8');
  writeFileSync(join(dir, 'empty.json'), JSON.stringify({}), 'utf8');
  writeFileSync(join(dir, 'ok.json'), JSON.stringify({ patches: [{ key: 'model', value: 'm' }] }), 'utf8');
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const layer = ConfigError.loadBundlePatchLayer(root) as unknown as Record<string, unknown>;
    assert.deepEqual(layer, { model: 'm' }, '非 .json 文件被跳过；无 patches 的文件不贡献任何键');
    assert.ok(stderr.mock.calls.some((call) => String(call[0]).includes('无法解析 bundle 补丁层')));
  } finally {
    stderr.mockRestore();
  }
});

test('loadBundlePatchLayer：patches 形状非法 ⇒ 跳过该文件而不是抛裸 TypeError（2026-12-12 CR5）', () => {
  const dir = join(root, '.attestkern', 'bundle-patches');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'non-array.json'), JSON.stringify({ patches: 5 }), 'utf8');
  writeFileSync(join(dir, 'null-entry.json'), JSON.stringify({ patches: [null, { key: 'model', value: 'm' }] }), 'utf8');
  writeFileSync(join(dir, 'null-doc.json'), 'null', 'utf8');
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const layer = ConfigError.loadBundlePatchLayer(root) as unknown as Record<string, unknown>;
    assert.deepEqual(layer, { model: 'm' }, '非法文件被跳过，合法条目仍生效');
    const told = stderr.mock.calls.map((call) => String(call[0])).join('');
    assert.ok(told.includes('patches 不是数组'), `应点名跳过原因，实际：${told}`);
    assert.ok(told.includes('形状非法'), '非对象文档按形状非法跳过');
  } finally {
    stderr.mockRestore();
  }
});

// ---------------------------------------------------------------------------
// validateConfig 的注册表接线：每个段校验器都必须真的被接进校验链
// ---------------------------------------------------------------------------

test('validateConfig：每个已注册段校验器都能在归一化路径上拦下「写错了」', () => {
  const cases: readonly (readonly [string, Record<string, unknown>])[] = [
    ['permission', { permission: { nope: 1 } }],
    ['ssrfPolicy', { ssrfPolicy: [] }],
    ['providerPresets', { providerPresets: {} }],
    ['limits', { limits: { nope: {} } }],
    ['capability', { capability: [] }],
    ['rbac', { rbac: [] }],
    ['decisionEngine', { decisionEngine: [] }],
    ['media', { media: [] }],
    ['plugin', { plugin: [] }],
    ['interjection', { interjection: [] }],
    ['calibratedAutonomy', { calibratedAutonomy: [] }],
    ['retrievalContext', { retrievalContext: { mode: 'nope' } }],
    ['semanticRecall', { semanticRecall: { mode: 'nope' } }],
    ['contextPolicy', { contextPolicy: [] }],
    ['toolCache', { toolCache: [] }],
    ['capflow', { capflow: { mode: 'nope' } }],
  ];
  for (const [section, raw] of cases) {
    assertConfigError(() => ConfigValidation.normalizeConfig(raw), section);
  }
});

test('validateConfig：全部段都合法时归一化路径放行（以上拒绝不是「一律拒绝」）', () => {
  assert.doesNotThrow(() =>
    ConfigValidation.normalizeConfig({
      permission: { defaultDecision: 'ask', rules: [{ toolName: 'shell', decision: 'deny' }] },
      ssrfPolicy: { metadataHosts: [] },
      limits: { http: { maxConnections: 8 } },
      capability: { enabled: true },
      rbac: { enabled: false },
      decisionEngine: { mode: 'off' },
      media: { maxFrames: 4 },
      plugin: { enabled: false },
      interjection: { relatedMarkers: ['接着'] },
      calibratedAutonomy: { enabled: false },
      retrievalContext: { mode: 'off' },
      semanticRecall: { mode: 'off' },
      contextPolicy: { degradeLadder: { compactionForce: false } },
      toolCache: { enabled: true },
      capflow: { mode: 'off' },
    }),
  );
});

test('validateMcpServers：重名条目 fail-closed（后一条会顶替前一条的连接与工具）', () => {
  assertConfigError(
    () =>
      McpServerConfigValidator.validate(
        asConfig({
          mcpServers: [
            { name: 'fs', command: 'node' },
            { name: 'fs', url: 'https://x/mcp' },
          ],
        }),
      ),
    '名称重复',
  );
});

test('validateSandboxEscalation：auto 提权 + 未声明基础档 ⇒ 拒绝（提权档可撤销隔离）', () => {
  assertConfigError(
    () =>
      ConfigValidation.validateSandboxEscalation(
        asConfig({ escalation: 'auto', elevatedSandbox: 'passthrough' }),
      ),
    '未声明 sandbox',
  );
  assert.doesNotThrow(() =>
    ConfigValidation.validateSandboxEscalation(asConfig({ elevatedSandbox: 'passthrough' })),
  );
  assert.doesNotThrow(() =>
    ConfigValidation.validateSandboxEscalation(
      asConfig({ escalation: 'ask', elevatedSandbox: 'passthrough' }),
    ),
  );
});
