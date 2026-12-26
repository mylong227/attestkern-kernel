/**
 * 域 B 覆盖补测：各配置段校验器（`config/*ConfigValidator.ts` + `mcpAuthConfigValidator`）。
 *
 * 每个校验器只测两类断言：
 * ① 「写错了」必须被点名拒绝（未知 key / 类型 / 枚举 / 缺失约束）；
 * ② 合法声明必须放行（避免把校验器写成「一律拒绝」的假绿）。
 *
 * 这些校验器直接返回错误消息而不抛错（见各文件头部注释：为了避免与 `configError` 循环依赖），
 * 故断言口径统一为「消息含某段文本」。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CalibratedAutonomyConfigValidator } from '../../../src/kernel/config/calibratedAutonomyConfigValidator.ts';
import { ConfigSectionGuard } from '../../../src/kernel/config/configSectionGuard.ts';
import { KernelEnv } from '../../../src/kernel/config/kernelEnv.ts';
import { CapabilityConfigValidator } from '../../../src/kernel/config/capabilityConfigValidator.ts';
import { CapFlowConfigValidator } from '../../../src/kernel/config/capflowConfigValidator.ts';
import { ContextPolicyConfigValidator } from '../../../src/kernel/config/contextPolicyConfigValidator.ts';
import type { FileConfig } from '../../../src/kernel/config/configFile.ts';
import { decisionEngineConfigValidator } from '../../../src/kernel/config/decisionEngineConfigValidator.ts';
import { dpapiConfig } from '../../../src/kernel/config/dpapiConfig.ts';
import { interjectionConfigValidator } from '../../../src/kernel/config/interjectionConfigValidator.ts';
import { limitsConfigValidator } from '../../../src/kernel/config/limitsConfigValidator.ts';
import { McpAuthConfigValidator } from '../../../src/kernel/config/mcpAuthConfigValidator.ts';
import { mediaConfigValidator } from '../../../src/kernel/config/mediaConfigValidator.ts';
import { permissionConfigValidator } from '../../../src/kernel/config/permissionConfigValidator.ts';
import { pluginConfigValidator } from '../../../src/kernel/config/pluginConfigValidator.ts';
import { providerPresetValidator } from '../../../src/kernel/config/providerPresetValidator.ts';
import { RbacConfigValidator } from '../../../src/kernel/config/rbacConfigValidator.ts';
import { RetrievalContextConfigValidator } from '../../../src/kernel/config/retrievalContextConfigValidator.ts';
import { SemanticRecallConfigValidator } from '../../../src/kernel/config/semanticRecallConfigValidator.ts';
import { ssrfPolicyValidator } from '../../../src/kernel/config/ssrfPolicyValidator.ts';
import { ToolCacheConfigValidator } from '../../../src/kernel/config/toolCacheConfigValidator.ts';
import { Shape } from '../../../src/foundation/shape/shape.ts';

/** 把任意字面量当作分层配置（只测运行时校验）。 */
const asConfig = (raw: Record<string, unknown>): FileConfig => raw as unknown as FileConfig;

/** 断言校验器拒绝（返回的必须是含 `needle` 的错误消息）。 */
const assertRejects = (message: string | undefined, needle: string): void => {
  assert.equal(typeof message, 'string', '应返回错误消息');
  assert.ok(
    String(message).includes(needle),
    `错误消息应含「${needle}」，实际：${String(message)}`,
  );
};

// ---------------------------------------------------------------------------
// mcp auth
// ---------------------------------------------------------------------------

test('McpAuthConfigValidator：结构 / 枚举 / 跨类型键 / 字段类型全部点名拒绝', () => {
  assertRejects(McpAuthConfigValidator.validate(null, 'a.b'), '必须是对象');
  assertRejects(McpAuthConfigValidator.validate([], 'a.b'), '必须是对象');
  assertRejects(McpAuthConfigValidator.validate({ type: 'basic' }, 'a.b'), 'type 必须是');
  assertRejects(
    McpAuthConfigValidator.validate({ type: 'none', token: 'k' }, 'a.b'),
    '不适用于 none 认证',
  );
  assertRejects(McpAuthConfigValidator.validate({ type: 'bearer', token: 1 }, 'a.b'), '必须是字符串');
  assertRejects(
    McpAuthConfigValidator.validate({ type: 'oauth', scopes: [1] }, 'a.b'),
    'scopes 必须是字符串数组',
  );
  assertRejects(
    McpAuthConfigValidator.validate({ type: 'oauth', scopes: 'read' }, 'a.b'),
    'scopes 必须是字符串数组',
  );
});

test('McpAuthConfigValidator：三种合法形态分别放行', () => {
  assert.equal(McpAuthConfigValidator.validate({ type: 'none' }, 'a.b'), undefined);
  assert.equal(
    McpAuthConfigValidator.validate({ type: 'bearer', tokenEnv: 'TOKEN' }, 'a.b'),
    undefined,
  );
  assert.equal(
    McpAuthConfigValidator.validate(
      { type: 'oauth', accessToken: 't', resource: 'r', scopes: ['read'] },
      'a.b',
    ),
    undefined,
  );
});

// ---------------------------------------------------------------------------
// capability
// ---------------------------------------------------------------------------

test('CapabilityConfigValidator：未声明与合法声明放行', () => {
  assert.equal(CapabilityConfigValidator.validate(asConfig({})), undefined);
  assert.equal(
    CapabilityConfigValidator.validate(
      asConfig({
        capability: {
          enabled: true,
          sources: ['assets/'],
          isolationDefaults: { trustTier: 'signed', isolation: 'wasm' },
        },
      }),
    ),
    undefined,
  );
});

test('CapabilityConfigValidator：结构 / 未知键 / 类型 / 内层枚举全部点名拒绝', () => {
  assertRejects(CapabilityConfigValidator.validate(asConfig({ capability: [] })), '必须是对象');
  assertRejects(
    CapabilityConfigValidator.validate(asConfig({ capability: { enabled: 'yes' } })),
    'enabled 必须是布尔值',
  );
  assertRejects(
    CapabilityConfigValidator.validate(asConfig({ capability: { sources: [1] } })),
    'sources 必须是字符串数组',
  );
  assertRejects(
    CapabilityConfigValidator.validate(asConfig({ capability: { isolationDefault: {} } })),
    '未知配置项 "isolationDefault"',
  );
  assertRejects(
    CapabilityConfigValidator.validate(asConfig({ capability: { isolationDefaults: [] } })),
    'isolationDefaults 必须是对象',
  );
  assertRejects(
    CapabilityConfigValidator.validate(
      asConfig({ capability: { isolationDefaults: { trust: 'verified' } } }),
    ),
    '未知配置项 "trust"',
  );
  assertRejects(
    CapabilityConfigValidator.validate(
      asConfig({ capability: { isolationDefaults: { trustTier: 'nope' } } }),
    ),
    'trustTier 取值非法',
  );
  assertRejects(
    CapabilityConfigValidator.validate(
      asConfig({ capability: { isolationDefaults: { isolation: 'nope' } } }),
    ),
    'isolation 取值非法',
  );
});

// ---------------------------------------------------------------------------
// decisionEngine（「声明未接线」事故现场，必须严格）
// ---------------------------------------------------------------------------

test('decisionEngineConfigValidator：未声明与合法段放行', () => {
  assert.equal(decisionEngineConfigValidator.validate(asConfig({})), undefined);
  assert.equal(
    decisionEngineConfigValidator.validate(
      asConfig({
        decisionEngine: {
          mode: 'shadow',
          repo: 'laya',
          pythonPath: 'python',
          modelDir: 'models',
          warm: true,
          timeoutMs: 1500,
          trace: false,
        },
      }),
    ),
    undefined,
  );
});

test('decisionEngineConfigValidator：结构 / 未知键 / 枚举 / 字段类型全部点名拒绝', () => {
  assertRejects(
    decisionEngineConfigValidator.validate(asConfig({ decisionEngine: [] })),
    'decisionEngine 应为对象',
  );
  assertRejects(
    decisionEngineConfigValidator.validate(asConfig({ decisionEngine: { pythonpath: 'x' } })),
    "含未知 key 'pythonpath'",
  );
  assertRejects(
    decisionEngineConfigValidator.validate(asConfig({ decisionEngine: { mode: 'on' } })),
    'decisionEngine.mode 只能是',
  );
  assertRejects(
    decisionEngineConfigValidator.validate(asConfig({ decisionEngine: { repo: '  ' } })),
    'decisionEngine.repo 应为非空字符串',
  );
  assertRejects(
    decisionEngineConfigValidator.validate(asConfig({ decisionEngine: { warm: 'yes' } })),
    'decisionEngine.warm 应为布尔值',
  );
  assertRejects(
    decisionEngineConfigValidator.validate(asConfig({ decisionEngine: { timeoutMs: 0 } })),
    'decisionEngine.timeoutMs 应为正有限数',
  );
  assertRejects(
    decisionEngineConfigValidator.validate(asConfig({ decisionEngine: { timeoutMs: '10' } })),
    'decisionEngine.timeoutMs 应为正有限数',
  );
});

test('decisionEngineConfigValidator：长值在诊断里被截断（不把整份配置回显进错误）', () => {
  const message = decisionEngineConfigValidator.validate(
    asConfig({ decisionEngine: { warm: 'x'.repeat(80) } }),
  );
  assert.ok(String(message).includes('…'), '超长值应截断为 …');
  assert.ok(String(message).length < 200);
});

// ---------------------------------------------------------------------------
// media
// ---------------------------------------------------------------------------

test('mediaConfigValidator：未声明与合法段放行（含全部字段）', () => {
  assert.equal(mediaConfigValidator.validate(asConfig({})), undefined);
  assert.equal(
    mediaConfigValidator.validate(
      asConfig({
        media: {
          ffmpegPath: '/usr/bin/ffmpeg',
          ffprobePath: '/usr/bin/ffprobe',
          maxFrames: 8,
          maxDimension: 1024,
          maxFrameBytes: 1024,
          maxTotalBytes: 2048,
          maxInputBytes: 4096,
          timeoutMs: 1000,
          sceneThreshold: 0.3,
          videoFormat: 'jpeg',
          jpegQuality: 80,
          extraSearchPaths: ['/opt/bin'],
        },
      }),
    ),
    undefined,
  );
});

test('mediaConfigValidator：结构 / 未知键 / 数值 / 路径 / 枚举 / 数组条目全部点名拒绝', () => {
  assertRejects(mediaConfigValidator.validate(asConfig({ media: [] })), 'media 应为对象');
  assertRejects(mediaConfigValidator.validate(asConfig({ media: { max_frame: 1 } })), '含未知 key');
  assertRejects(
    mediaConfigValidator.validate(asConfig({ media: { maxFrames: '8' } })),
    'media.maxFrames 应为有限数',
  );
  assertRejects(
    mediaConfigValidator.validate(asConfig({ media: { ffmpegPath: '' } })),
    '应为非空字符串路径',
  );
  assertRejects(
    mediaConfigValidator.validate(asConfig({ media: { videoFormat: 'gif' } })),
    'videoFormat 只能是',
  );
  assertRejects(
    mediaConfigValidator.validate(asConfig({ media: { extraSearchPaths: '/opt' } })),
    'extraSearchPaths 应为字符串数组',
  );
  assertRejects(
    mediaConfigValidator.validate(asConfig({ media: { extraSearchPaths: [''] } })),
    '含非法条目',
  );
  // 超长非法值在诊断里被截断（不把整份配置回显进错误）
  const truncated = mediaConfigValidator.validate(
    asConfig({ media: { ffmpegPath: ' '.repeat(80) } }),
  );
  assert.ok(String(truncated).includes('…'), '超长值应截断为 …');
  assert.ok(String(truncated).length < 200);
  // 非字符串值走 String(value) 诊断分支
  assertRejects(
    mediaConfigValidator.validate(asConfig({ media: { maxFrames: Number.NaN } })),
    'media.maxFrames 应为有限数',
  );
});

// ---------------------------------------------------------------------------
// permission
// ---------------------------------------------------------------------------

test('permissionConfigValidator：未声明与合法规则放行', () => {
  assert.equal(permissionConfigValidator.validate(asConfig({})), undefined);
  assert.equal(permissionConfigValidator.validate(asConfig({ permission: {} })), undefined);
  assert.equal(
    permissionConfigValidator.validate(asConfig({ permission: { defaultDecision: 'ask' } })),
    undefined,
  );
  assert.equal(
    permissionConfigValidator.validate(
      asConfig({
        permission: {
          defaultDecision: 'ask',
          rules: [{ toolName: 'shell', decision: 'deny', commandPrefix: 'rm' }],
        },
      }),
    ),
    undefined,
  );
});

test('permissionConfigValidator：未知键 / 裁决枚举 / 规则形状 / 缺约束全部点名拒绝', () => {
  assertRejects(permissionConfigValidator.validate(asConfig({ permission: [] })), '应为对象');
  assertRejects(
    permissionConfigValidator.validate(asConfig({ permission: { rule: [] } })),
    '未知配置项 "rule"',
  );
  assertRejects(
    permissionConfigValidator.validate(asConfig({ permission: { defaultDecision: 'ok' } })),
    '取值 "ok" 非法',
  );
  assertRejects(
    permissionConfigValidator.validate(asConfig({ permission: { rules: {} } })),
    'rules 应为数组',
  );
  assertRejects(
    permissionConfigValidator.validate(asConfig({ permission: { rules: ['x'] } })),
    '应为对象',
  );
  assertRejects(
    permissionConfigValidator.validate(
      asConfig({ permission: { rules: [{ toolName: 'a', decision: 'allow', extra: 1 }] } }),
    ),
    '未知配置项 "extra"',
  );
  assertRejects(
    permissionConfigValidator.validate(asConfig({ permission: { rules: [{ toolName: 'a' }] } })),
    '缺 decision',
  );
  assertRejects(
    permissionConfigValidator.validate(
      asConfig({ permission: { rules: [{ decision: 'allow' }] } }),
    ),
    '至少需要一个约束',
  );
  assertRejects(
    permissionConfigValidator.validate(
      asConfig({ permission: { rules: [{ toolName: 'a', decision: 'maybe' }] } }),
    ),
    'rules[0].decision 取值 "maybe" 非法',
  );
  assertRejects(
    permissionConfigValidator.validate(
      asConfig({ permission: { rules: [{ toolName: '', decision: 'allow' }] } }),
    ),
    '应为非空字符串',
  );
});

// ---------------------------------------------------------------------------
// plugin
// ---------------------------------------------------------------------------

test('pluginConfigValidator：未声明与合法段放行', () => {
  assert.equal(pluginConfigValidator.validate(asConfig({})), undefined);
  assert.equal(
    pluginConfigValidator.validate(
      asConfig({ plugin: { enabled: true, dir: 'plugins', only: ['a'], permissions: ['fs.read'] } }),
    ),
    undefined,
  );
});

test('pluginConfigValidator：结构 / 未知键 / 类型 / 权限值域全部点名拒绝', () => {
  assertRejects(pluginConfigValidator.validate(asConfig({ plugin: [] })), 'plugin 应为对象');
  assertRejects(pluginConfigValidator.validate(asConfig({ plugin: { on: true } })), '含未知 key');
  assertRejects(
    pluginConfigValidator.validate(asConfig({ plugin: { enabled: 'yes' } })),
    'enabled 必须是布尔值',
  );
  assertRejects(pluginConfigValidator.validate(asConfig({ plugin: { dir: ' ' } })), 'dir 必须是非空字符串');
  assertRejects(
    pluginConfigValidator.validate(asConfig({ plugin: { only: [''] } })),
    'only 必须是非空字符串数组',
  );
  assertRejects(
    pluginConfigValidator.validate(asConfig({ plugin: { permissions: [1] } })),
    'permissions 必须是字符串数组',
  );
  assertRejects(
    pluginConfigValidator.validate(asConfig({ plugin: { permissions: ['fs.everything'] } })),
    '含未知权限',
  );
});

// ---------------------------------------------------------------------------
// rbac
// ---------------------------------------------------------------------------

test('RbacConfigValidator：未声明与合法段放行', () => {
  assert.equal(RbacConfigValidator.validate({}), undefined);
  assert.equal(
    RbacConfigValidator.validate({
      rbac: {
        enabled: true,
        role: 'main',
        roles: { main: { allow: ['fs.read'], deny: [], mutating: false } },
      },
    }),
    undefined,
  );
});

test('RbacConfigValidator：门禁开而无角色 / 角色表形状 / 未知键全部点名拒绝', () => {
  assertRejects(RbacConfigValidator.validate({ rbac: [] }), 'rbac 段必须是对象');
  assertRejects(RbacConfigValidator.validate({ rbac: { enable: true } }), '未知配置项 "enable"');
  assertRejects(
    RbacConfigValidator.validate({ rbac: { enabled: 'yes' } }),
    'rbac.enabled 必须是布尔值',
  );
  assertRejects(RbacConfigValidator.validate({ rbac: { role: '' } }), 'rbac.role 必须是非空字符串');
  assertRejects(
    RbacConfigValidator.validate({ rbac: { enabled: true } }),
    '必须给出 rbac.role',
  );
  assertRejects(RbacConfigValidator.validate({ rbac: { roles: [] } }), '必须是「角色名 → 规格」对象');
  assertRejects(
    RbacConfigValidator.validate({ rbac: { roles: { main: [] } } }),
    'rbac.roles.main 必须是对象',
  );
  assertRejects(
    RbacConfigValidator.validate({ rbac: { roles: { main: { allow: ['a'], x: 1 } } } }),
    '未知配置项 "x"',
  );
  assertRejects(
    RbacConfigValidator.validate({ rbac: { roles: { main: { deny: [] } } } }),
    'allow 必须是字符串数组',
  );
  assertRejects(
    RbacConfigValidator.validate({ rbac: { roles: { main: { allow: [], deny: [1] } } } }),
    'deny 必须是字符串数组',
  );
  assertRejects(
    RbacConfigValidator.validate({ rbac: { roles: { main: { allow: [], mutating: 'no' } } } }),
    'mutating 必须是布尔值',
  );
  assertRejects(RbacConfigValidator.validate({ rbac: { roles: { ' ': { allow: [] } } } }), '空角色名');
});

test('RbacConfigValidator：null 输入按未声明处理（不抛）', () => {
  assert.equal(RbacConfigValidator.validate(null), undefined);
});

// ---------------------------------------------------------------------------
// ssrfPolicy
// ---------------------------------------------------------------------------

test('ssrfPolicyValidator：未声明与合法段放行；显式空数组表示清空', () => {
  assert.equal(ssrfPolicyValidator.validate(asConfig({})), undefined);
  assert.equal(
    ssrfPolicyValidator.validate(asConfig({ ssrfPolicy: { metadataHosts: [] } })),
    undefined,
  );
  assert.equal(
    ssrfPolicyValidator.validate(
      asConfig({ ssrfPolicy: { metadataHosts: ['Metadata.Internal'], internalSuffixes: ['.corp'] } }),
    ),
    undefined,
  );
});

test('ssrfPolicyValidator：结构 / 未知键 / 非数组 / 非法条目全部点名拒绝', () => {
  assertRejects(ssrfPolicyValidator.validate(asConfig({ ssrfPolicy: [] })), 'ssrfPolicy 应为对象');
  assertRejects(
    ssrfPolicyValidator.validate(asConfig({ ssrfPolicy: { hosts: [] } })),
    '含未知 key',
  );
  assertRejects(
    ssrfPolicyValidator.validate(asConfig({ ssrfPolicy: { metadataHosts: 'a' } })),
    '应为数组',
  );
  assertRejects(
    ssrfPolicyValidator.validate(asConfig({ ssrfPolicy: { metadataHosts: ['bad host'] } })),
    '非法主机',
  );
  assertRejects(
    ssrfPolicyValidator.validate(asConfig({ ssrfPolicy: { internalSuffixes: ['corp'] } })),
    'internalSuffixes',
  );
  assertRejects(
    ssrfPolicyValidator.validate(asConfig({ ssrfPolicy: { ipv4Blocks: ['not-a-cidr'] } })),
    'ipv4Blocks',
  );
});

// ---------------------------------------------------------------------------
// interjection
// ---------------------------------------------------------------------------

test('interjectionConfigValidator：未声明与合法段放行', () => {
  assert.equal(interjectionConfigValidator.validate(asConfig({})), undefined);
  assert.equal(
    interjectionConfigValidator.validate(
      asConfig({ interjection: { relatedMarkers: ['接着'], contextMessages: 3, contextChars: 2000 } }),
    ),
    undefined,
  );
});

test('interjectionConfigValidator：结构 / 未知键 / 非数组 / 坏词条全部点名拒绝', () => {
  assertRejects(interjectionConfigValidator.validate(asConfig({ interjection: [] })), '应为对象');
  assertRejects(
    interjectionConfigValidator.validate(asConfig({ interjection: { words: [] } })),
    '含未知 key',
  );
  assertRejects(
    interjectionConfigValidator.validate(asConfig({ interjection: { relatedMarkers: 'x' } })),
    'relatedMarkers 应为数组',
  );
  assertRejects(
    interjectionConfigValidator.validate(asConfig({ interjection: { interruptMarkers: [''] } })),
    'interruptMarkers',
  );
});

// ---------------------------------------------------------------------------
// limits（接线到 RuntimeLimits.validateConfig）
// ---------------------------------------------------------------------------

test('limitsConfigValidator：未声明与合法段放行；未知段/键/非整数/越界点名拒绝', () => {
  assert.equal(limitsConfigValidator.validate(asConfig({})), undefined);
  assert.equal(limitsConfigValidator.validate(asConfig({ limits: { http: { maxConnections: 8 } } })), undefined);
  assertRejects(
    limitsConfigValidator.validate(asConfig({ limits: { nope: {} } })),
    "含未知段 'nope'",
  );
  assertRejects(
    limitsConfigValidator.validate(asConfig({ limits: { http: { nope: 1 } } })),
    "含未知 key 'nope'",
  );
  assertRejects(
    limitsConfigValidator.validate(asConfig({ limits: { http: { maxConnections: 1.5 } } })),
    '应为整数',
  );
  assertRejects(
    limitsConfigValidator.validate(asConfig({ limits: { http: { maxConnections: 0 } } })),
    '应在',
  );
  assertRejects(limitsConfigValidator.validate(asConfig({ limits: [] })), 'limits 应为对象');
});

// ---------------------------------------------------------------------------
// ConfigSectionGuard 家族（toolCache / capflow / calibratedAutonomy /
// retrievalContext / semanticRecall / contextPolicy）
// ---------------------------------------------------------------------------

test('ConfigSectionGuard.loadDefaults：形状不符/文件缺失 fail-closed（2026-12-12 CR P2-9）', () => {
  assert.throws(
    () =>
      ConfigSectionGuard.loadDefaults(
        'kernel/semantic-recall',
        Shape.objectOf({ mode: Shape.literal('on') }),
        "需要 mode: 'on'",
      ),
    (error: unknown) =>
      (error as { code?: string }).code === 'CONFIG_ERROR' &&
      /形状非法/u.test((error as Error).message),
  );
  assert.throws(
    () => ConfigSectionGuard.loadDefaults('kernel/does-not-exist', Shape.isObject, 'x'),
    (error: unknown) => (error as { code?: string }).code === 'NOT_FOUND',
  );
});

test('ConfigSectionGuard 家族：未声明一律放行', () => {
  assert.equal(ToolCacheConfigValidator.validate(asConfig({})), undefined);
  assert.equal(CapFlowConfigValidator.validate(asConfig({})), undefined);
  assert.equal(CalibratedAutonomyConfigValidator.validate(asConfig({})), undefined);
  assert.equal(RetrievalContextConfigValidator.validate(asConfig({})), undefined);
  assert.equal(SemanticRecallConfigValidator.validate(asConfig({})), undefined);
  assert.equal(ContextPolicyConfigValidator.validate(asConfig({})), undefined);
});

test('ConfigSectionGuard 家族：合法段放行', () => {
  assert.equal(
    ToolCacheConfigValidator.validate(asConfig({ toolCache: { enabled: true, maxEntries: 8 } })),
    undefined,
  );
  assert.equal(
    CapFlowConfigValidator.validate(asConfig({ capflow: { mode: 'enforce', policyPath: 'p.json' } })),
    undefined,
  );
  assert.equal(
    CalibratedAutonomyConfigValidator.validate(
      asConfig({
        calibratedAutonomy: {
          enabled: true,
          alpha: { readOnly: 0.2, stateMutating: 0.1, privilegedActuate: 0.05 },
          minCalibration: 30,
        },
      }),
    ),
    undefined,
  );
  assert.equal(
    RetrievalContextConfigValidator.validate(
      asConfig({ retrievalContext: { mode: 'bm25', rewriter: 'model', maxSnippets: 4, maxTokens: 900 } }),
    ),
    undefined,
  );
  assert.equal(
    SemanticRecallConfigValidator.validate(asConfig({ semanticRecall: { mode: 'on' } })),
    undefined,
  );
  assert.equal(
    ContextPolicyConfigValidator.validate(
      asConfig({ contextPolicy: { degradeLadder: { shapersAggressive: true }, cacheGuard: { hitRateFloor: 0.5 } } }),
    ),
    undefined,
  );
});

test('ConfigSectionGuard 家族：结构 / 未知键 / 类型 / 区间 / 嵌套路径全部点名拒绝', () => {
  assertRejects(ToolCacheConfigValidator.validate(asConfig({ toolCache: [] })), 'toolCache 应为对象');
  assertRejects(
    ToolCacheConfigValidator.validate(asConfig({ toolCache: { max_entries: 1 } })),
    '含未知配置项 "max_entries"',
  );
  assertRejects(
    ToolCacheConfigValidator.validate(asConfig({ toolCache: { enabled: 'yes' } })),
    '必须是布尔值',
  );
  assertRejects(
    ToolCacheConfigValidator.validate(asConfig({ toolCache: { maxEntries: 0 } })),
    '必须是正整数',
  );
  assertRejects(
    CapFlowConfigValidator.validate(asConfig({ capflow: { mode: 'on' } })),
    "必须为 'off' 或 'shadow' 或 'enforce'",
  );
  assertRejects(
    CapFlowConfigValidator.validate(asConfig({ capflow: { policyPath: '  ' } })),
    '必须是非空字符串',
  );
  assertRejects(
    CalibratedAutonomyConfigValidator.validate(
      asConfig({ calibratedAutonomy: { alpha: { readOnly: 1 } } }),
    ),
    'calibratedAutonomy.alpha.readOnly 必须是 (0,1) 开区间内的数值',
  );
  assertRejects(
    CalibratedAutonomyConfigValidator.validate(
      asConfig({ calibratedAutonomy: { alpha: { other: 0.1 } } }),
    ),
    'alpha 含未知配置项 "other"',
  );
  assertRejects(
    CalibratedAutonomyConfigValidator.validate(asConfig({ calibratedAutonomy: { minCalibration: 0 } })),
    'minCalibration 必须是正整数',
  );
  assertRejects(
    RetrievalContextConfigValidator.validate(asConfig({ retrievalContext: { mode: 'hybrid' } })),
    'retrievalContext.mode 必须为',
  );
  assertRejects(
    SemanticRecallConfigValidator.validate(asConfig({ semanticRecall: { mode: 'on', extra: 1 } })),
    '含未知配置项 "extra"',
  );
  assertRejects(
    ContextPolicyConfigValidator.validate(
      asConfig({ contextPolicy: { degradeLadder: [] } }),
    ),
    'contextPolicy.degradeLadder 应为对象',
  );
  assertRejects(
    ContextPolicyConfigValidator.validate(
      asConfig({ contextPolicy: { degradeLadder: { shapersAggressive: 'yes' } } }),
    ),
    '必须是布尔值',
  );
  assertRejects(
    ContextPolicyConfigValidator.validate(
      asConfig({ contextPolicy: { cacheGuard: { hitRateFloor: 2 } } }),
    ),
    '(0,1) 开区间',
  );
});

test('CalibratedAutonomyConfigValidator.resolve：未配置 = 出厂默认 + off；用户键逐键覆盖', () => {
  const defaults = CalibratedAutonomyConfigValidator.resolve();
  assert.equal(defaults.enabled, false);
  assert.ok(defaults.alpha.READ_ONLY > 0 && defaults.alpha.READ_ONLY < 1);
  assert.ok(defaults.minCalibration >= 1);

  const overridden = CalibratedAutonomyConfigValidator.resolve({
    enabled: true,
    alpha: { readOnly: 0.05 },
    minCalibration: 2,
  });
  assert.equal(overridden.enabled, true);
  assert.equal(overridden.alpha.READ_ONLY, 0.05);
  assert.equal(overridden.alpha.STATE_MUTATING, defaults.alpha.STATE_MUTATING);
  assert.equal(overridden.minCalibration, 2);
});

test('RetrievalContextConfigValidator.resolve：非法枚举 fail-closed 回落出厂缺省，不给未知值放行', () => {
  const defaults = RetrievalContextConfigValidator.resolve();
  const bogus = RetrievalContextConfigValidator.resolve({
    mode: 'hybrid',
    rewriter: 'bogus',
    rerank: 'bogus',
  } as unknown as Parameters<typeof RetrievalContextConfigValidator.resolve>[0]);
  assert.equal(bogus.mode, defaults.mode);
  assert.equal(bogus.rewriter, defaults.rewriter);
  assert.equal(bogus.rerank, defaults.rerank);
  const explicit = RetrievalContextConfigValidator.resolve({
    mode: 'bm25',
    rewriter: 'model',
    rerank: 'off',
    maxSnippets: 3,
  });
  assert.equal(explicit.mode, 'bm25');
  assert.equal(explicit.rewriter, 'model');
  assert.equal(explicit.rerank, 'off');
  assert.equal(explicit.maxSnippets, 3);
});

test('ContextPolicyConfigValidator.resolve：未配置 = 出厂默认两级全关', () => {
  const defaults = ContextPolicyConfigValidator.resolve();
  assert.equal(typeof defaults.degradeLadder.shapersAggressive, 'boolean');
  assert.equal(defaults.cacheGuard.hitRateFloor, undefined);
  const overridden = ContextPolicyConfigValidator.resolve({
    degradeLadder: { compactionForce: true },
    cacheGuard: { hitRateFloor: 0.4 },
  });
  assert.equal(overridden.degradeLadder.compactionForce, true);
  assert.equal(overridden.cacheGuard.hitRateFloor, 0.4);
});

test('SemanticRecallConfigValidator.requested：显式 mode 恒优先于 env 别名', () => {
  assert.equal(SemanticRecallConfigValidator.requested({ mode: 'on' }), true);
  assert.equal(SemanticRecallConfigValidator.requested({ mode: 'off' }), false, '显式 off 压过 env 别名');
  assert.equal(typeof SemanticRecallConfigValidator.requested(), 'boolean');
});

test('SemanticRecallConfigValidator.requested：段缺省时 env 别名 ATTESTKERN_SEMANTIC_RECALL=1 生效', () => {
  assert.equal(
    KernelEnv.withSnapshot({ ATTESTKERN_SEMANTIC_RECALL: '1' }, () =>
      SemanticRecallConfigValidator.requested(undefined, KernelEnv.capture()),
    ),
    true,
  );
  assert.equal(
    KernelEnv.withSnapshot({ ATTESTKERN_SEMANTIC_RECALL: '0' }, () =>
      SemanticRecallConfigValidator.requested(undefined, KernelEnv.capture()),
    ),
    false,
  );
});

// ---------------------------------------------------------------------------
// providerPresets（内容校验复用运行时求解器）
// ---------------------------------------------------------------------------

test('providerPresetValidator：未声明 / 非数组 / 非法条目 / 合法追加 的口径', () => {
  assert.equal(providerPresetValidator.validate(asConfig({})), undefined);
  assertRejects(
    providerPresetValidator.validate(asConfig({ providerPresets: {} })),
    'providerPresets 应为数组',
  );
  assert.equal(
    providerPresetValidator.validate(
      asConfig({
        providerPresets: [
          {
            id: 'my-gw',
            label: 'My GW',
            adapter: 'openai',
            baseUrl: 'https://gw.internal/v1',
            defaultModel: 'my-model',
            needsKey: true,
            models: ['my-model'],
            notes: '内网网关',
          },
        ],
      }),
    ),
    undefined,
    '合法自定义预设应放行',
  );
  assertRejects(
    providerPresetValidator.validate(asConfig({ providerPresets: [{ id: 'x' }] })),
    'providerPresets',
  );
});

// ---------------------------------------------------------------------------
// DpapiConfig（环境相关：真实加解密只在 Windows + 可用 DPAPI 时成立）
// ---------------------------------------------------------------------------

test('DpapiConfig：非 dpapi 字段的读写路径不改动配置', () => {
  const cfg = asConfig({ model: 'm' });
  const sealed = dpapiConfig.seal(cfg) as unknown as Record<string, unknown>;
  assert.deepEqual(sealed, { model: 'm' });
  const opened = dpapiConfig.open(cfg) as unknown as Record<string, unknown>;
  assert.deepEqual(opened, { model: 'm' });
});

test.skipIf(process.platform !== 'win32')(
  'DpapiConfig：密文不可解密时给出可行动的配置错误（不是静默空值）',
  () => {
    assert.throws(
      () => dpapiConfig.open(asConfig({ apiKeyDpapi: 'not-a-cipher' })),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.ok(
          error.message.includes('解密失败') && error.message.includes('重新填写 API Key'),
          `错误应可行动，实际：${error.message}`,
        );
        return true;
      },
    );
  },
);

test.skipIf(process.platform !== 'win32')(
  'DpapiConfig：明文已存在时不动密文形态，且密文字段不会原样留在配置里',
  () => {
    // `open` 的删密文分支只在 DPAPI 可用（win32）时执行：非 Windows 直接原样返回配置，
    // 明文/密文并存是合法中间态（该不变量由 Windows 侧钉住，POSIX 上跳过）。
    const opened = dpapiConfig.open(
      asConfig({ providerKeys: { deepseek: 'plain' }, providerKeysDpapi: { deepseek: 'cipher' } }),
    ) as unknown as Record<string, unknown>;
    assert.deepEqual(opened['providerKeys'], { deepseek: 'plain' });
    assert.equal('providerKeysDpapi' in opened, false, '密文形态不得与明文并存（避免读方拿错形态）');
  },
);
