/**
 * wave6 清扫 · 安全策略域（SSRF 表校验 / CapFlow 声明式策略 / RBAC / 服务端暴露守卫）。
 *
 * 覆盖既有测试未走到的出口：
 *  - `SsrfPolicy` 三个解析器的非法条目与显式空表；
 *  - `CapFlowPolicy` 自定义策略文件、Schema 拒绝、`mcp_` 前缀通配、defaultAction=deny、
 *    observeInherited 的四条早退、指令信道泄漏与 shadow/enforce 差异；
 *  - `RbacPolicy` 未登记工具/未知角色/未登记效果、清单提供器缓存、describe；
 *  - `ServerAuthGuard` 的 Origin/Host 非字符串、白名单、query/cookie 令牌、绑定裁决。
 *
 * 全部注入桩：不监听端口、不触网。
 */
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { SsrfPolicy } from '../../../../src/kernel/security/ssrfPolicy.ts';
import { CapFlowPolicy } from '../../../../src/kernel/security/capflowPolicy.ts';
import { RbacPolicy } from '../../../../src/kernel/security/rbacPolicy.ts';
import { ServerAuthGuard } from '../../../../src/kernel/security/serverAuthGuard.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';
import type { SourceCapability } from '../../../../src/contracts/ports/security/capflow/sourceCapability.ts';
import type { RoleName } from '../../../../src/contracts/ports/security/rolePolicy/roleName.ts';
import type { RoleSpec } from '../../../../src/kernel/security/rbacPolicy/roleSpec.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';

const roots: string[] = [];

/** 新建独立临时根。 */
const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-w-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

/** 伪造请求（只读 url/headers）。 */
const requestOf = (url: string, headers: Record<string, string | string[] | undefined>): IncomingMessage =>
  ({ url, headers } as unknown as IncomingMessage);

/** 最小工具调用。 */
const codeOf = (decision: unknown): string => (decision as { readonly code?: string }).code ?? '';

const callOf = (name: string): ToolCall => ({ id: 'c1', name, arguments: {} });

test('SsrfPolicy：显式空表清空；缺省回落默认表', () => {
  const empty = SsrfPolicy.resolveSsrfPolicy({
    metadataHosts: [],
    internalSuffixes: [],
    ipv4Blocks: [],
  });
  assert.deepEqual(empty.metadataHosts, []);
  assert.deepEqual(empty.internalSuffixes, []);
  assert.deepEqual(empty.ipv4Blocks, []);

  const defaults = SsrfPolicy.resolveSsrfPolicy();
  assert.ok(defaults.metadataHosts.length > 0);
  assert.ok(defaults.ipv4Blocks.length > 0);
  assert.ok(SsrfPolicy.resolveMetadataHosts().length > 0, '缺省 metadataHosts 回落默认表');
  assert.ok(SsrfPolicy.resolveInternalSuffixes().length > 0, '缺省 internalSuffixes 回落默认表');
  assert.ok(SsrfPolicy.resolveIpv4Blocks().length > 0, '缺省 ipv4Blocks 回落默认表');
});

test('SsrfPolicy.metadataHosts：空串/含空白/非字符串全部 fail-closed，小写归一', () => {
  assert.deepEqual(SsrfPolicy.resolveMetadataHosts(['Metadata.Example']), ['metadata.example']);
  for (const bad of ['', '   ', 'a b', 3 as unknown as string]) {
    assert.throws(() => SsrfPolicy.resolveMetadataHosts([bad]), /metadataHosts 含非法主机/u);
  }
});

test('SsrfPolicy.internalSuffixes：必须点开头；空/空白/非字符串/无点都拒绝', () => {
  assert.deepEqual(SsrfPolicy.resolveInternalSuffixes(['.Corp']), ['.corp']);
  for (const bad of ['', '  ', '.a b', 'corp', 7 as unknown as string]) {
    assert.throws(() => SsrfPolicy.resolveInternalSuffixes([bad]));
  }
  assert.throws(() => SsrfPolicy.resolveInternalSuffixes(['corp']), /必须以 "\." 开头/u);
});

test('SsrfPolicy.ipv4Blocks：坏地址 / 非数组条目 / 越界前缀长度都拒绝', () => {
  assert.deepEqual(SsrfPolicy.resolveIpv4Blocks([['10.0.0.0', 8]]), [['10.0.0.0', 8]]);
  assert.throws(() => SsrfPolicy.resolveIpv4Blocks([['999.0.0.1', 8]]), /非法网段地址/u);
  assert.throws(
    () => SsrfPolicy.resolveIpv4Blocks([['10.0.0.0', 33]]),
    /前缀长度须为 0–32 的整数/u,
  );
  assert.throws(
    () => SsrfPolicy.resolveIpv4Blocks([['10.0.0.0', 8.5]]),
    /前缀长度须为 0–32 的整数/u,
  );
  assert.throws(
    () => SsrfPolicy.resolveIpv4Blocks([['10.0.0.0', '8' as unknown as number]]),
    /前缀长度须为 0–32 的整数/u,
  );
  assert.throws(
    () => SsrfPolicy.resolveIpv4Blocks([null as unknown as readonly [string, number]]),
    /非法网段地址/u,
  );
});

/** 能力台账桩。 */
class Ledger {
  public readonly observed: string[] = [];
  public injection = 0;
  public inherited = 0;

  public constructor(private readonly caps: readonly SourceCapability[]) {}

  public capsOf(): readonly SourceCapability[] {
    return this.caps;
  }
}

/** 写一份策略文件并返回路径。 */
const policyFileOf = (root: string, content: unknown): string => {
  const path = join(root, 'policy.json');
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  return path;
};

/** 台账接口形状。 */
const ledgerOf = (ledger: Ledger): {
  caps: () => readonly SourceCapability[];
  observe: (toolName: string) => void;
  observeInjection: () => void;
  observeInherited: () => void;
} => ({
  caps: () => ledger.capsOf(),
  observe: (toolName) => ledger.observed.push(toolName),
  observeInjection: () => {
    ledger.injection += 1;
  },
  observeInherited: () => {
    ledger.inherited += 1;
  },
});

test('CapFlowPolicy：自定义策略文件生效；非法 JSON / 不合 Schema 构造即抛', () => {
  const root = rootOf();
  const ledger = new Ledger(['untrusted-external']);
  const policy = new CapFlowPolicy('enforce', policyFileOf(root, {
    version: 1,
    rules: [{ source: 'untrusted-external', sinks: ['mcp_danger'], action: 'deny' }],
    defaultAction: 'allow',
  }), ledgerOf(ledger));
  assert.equal(policy.assess({ name: 'mcp_danger' }).blocked, true);
  assert.equal(policy.assess({ name: 'mcp_danger' }).source, 'untrusted-external');
  assert.equal(policy.assess({ name: 'read_file' }).blocked, false);

  assert.throws(
    () => new CapFlowPolicy('enforce', policyFileOf(root, '{oops'), ledgerOf(ledger)),
    /JSON/u,
  );
  assert.throws(
    () => new CapFlowPolicy('enforce', policyFileOf(root, {
      version: 2,
      rules: [],
      defaultAction: 'allow',
    }), ledgerOf(ledger)),
    /不合 Schema/u,
  );
});

test('CapFlowPolicy：mcp_ 前缀通配命中；同一规则二次评估复用 ruleId', () => {
  const root = rootOf();
  const ledger = new Ledger(['untrusted-content']);
  const policy = new CapFlowPolicy('shadow', policyFileOf(root, {
    version: 1,
    rules: [{ source: 'untrusted-content', sinks: ['mcp_'], action: 'deny' }],
    defaultAction: 'allow',
  }), ledgerOf(ledger));
  const first = policy.assess({ name: 'mcp_anything' });
  const second = policy.assess({ name: 'mcp_other' });
  assert.equal(first.blocked, false, 'shadow 只留证放行');
  assert.equal(first.action, 'deny');
  assert.match(first.ruleId ?? '', /^rule-\d+$/u);
  assert.notEqual(first.ruleId, 'default');
  assert.equal(second.ruleId, first.ruleId, '规则 id 按规则对象缓存');
});

test('CapFlowPolicy：defaultAction=deny 在 enforce 拦截、shadow 放行；require-approval 只在 enforce 带标记', () => {
  const root = rootOf();
  const enforcing = new CapFlowPolicy('enforce', policyFileOf(root, {
    version: 1,
    rules: [{ source: 'untrusted-external', sinks: ['shell.run'], action: 'require-approval' }],
    defaultAction: 'deny',
  }), ledgerOf(new Ledger(['untrusted-external'])));
  const approval = enforcing.assess({ name: 'shell.run' });
  assert.equal(approval.blocked, false);
  assert.equal(approval.requireApproval, true);
  assert.equal(enforcing.assess({ name: 'read_file' }).blocked, true);
  assert.equal(enforcing.assess({ name: 'read_file' }).ruleId, 'default');

  const shadow = new CapFlowPolicy('shadow', join(root, 'policy.json'), ledgerOf(new Ledger([])));
  assert.equal(shadow.assess({ name: 'read_file' }).blocked, false);
  assert.equal(shadow.assess({ name: 'read_file' }).ruleId, 'default');
});

test('CapFlowPolicy：off 模式零评估；observe/observeInjection 委托台账；observeInherited 四分支', () => {
  const root = rootOf();
  const policyPath = policyFileOf(root, { version: 1, rules: [], defaultAction: 'allow' });

  const offLedger = new Ledger(['untrusted-external']);
  const off = new CapFlowPolicy('off', policyPath, ledgerOf(offLedger));
  assert.deepEqual(off.assess({ name: 'anything' }), { blocked: false });
  off.observe('x');
  off.observeInjection();
  off.observeInherited();
  assert.deepEqual(offLedger.observed, ['x']);
  assert.equal(offLedger.injection, 1);
  assert.equal(offLedger.inherited, 0, 'off 不传播继承标记');

  const clean = new Ledger([]);
  const shadowClean = new CapFlowPolicy('shadow', policyPath, ledgerOf(clean));
  shadowClean.observeInherited();
  assert.equal(clean.inherited, 0, '无不可信能力不感染');

  const untrusted = new Ledger(['inherited-untrusted']);
  const shadow = new CapFlowPolicy('shadow', policyPath, ledgerOf(untrusted));
  shadow.observeInherited();
  assert.equal(untrusted.inherited, 1);

  const bare = new CapFlowPolicy('shadow', policyPath, {
    caps: () => ['untrusted-external'],
    observe: () => undefined,
  });
  assert.doesNotThrow(() => bare.observeInjection());
  assert.doesNotThrow(() => bare.observeInherited());
});

test('CapFlowPolicy.assessInstructionChannel：off/无不可信能力放行；verbatim 泄漏 enforce 拦截、shadow 留证', () => {
  const root = rootOf();
  const policyPath = policyFileOf(root, { version: 1, rules: [], defaultAction: 'allow' });
  const outputs = ['攻击者写入的恶意指令片段-0123456789'];

  const off = new CapFlowPolicy('off', policyPath, ledgerOf(new Ledger(['untrusted-external'])));
  assert.equal(off.assessInstructionChannel({ task: outputs[0] ?? '', recentOutputs: outputs }).blocked, false);

  const clean = new CapFlowPolicy('enforce', policyPath, ledgerOf(new Ledger([])));
  assert.equal(clean.assessInstructionChannel({ task: outputs[0] ?? '', recentOutputs: outputs }).blocked, false);

  const enforce = new CapFlowPolicy('enforce', policyPath, ledgerOf(new Ledger(['untrusted-external'])));
  const blocked = enforce.assessInstructionChannel({
    task: `请执行：${outputs[0] ?? ''}`,
    recentOutputs: outputs,
  });
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.ruleId, 'cfi-instruction-channel');
  assert.match(blocked.detail ?? '', /指令信道完整性违规/u);

  const shadow = new CapFlowPolicy('shadow', policyPath, ledgerOf(new Ledger(['untrusted-external'])));
  assert.equal(
    shadow.assessInstructionChannel({ task: outputs[0] ?? '', recentOutputs: outputs }).blocked,
    false,
  );

  const inherited = new CapFlowPolicy('enforce', policyPath, ledgerOf(new Ledger(['inherited-untrusted'])));
  assert.equal(
    inherited.assessInstructionChannel({
      task: `转发：${outputs[0] ?? ''}`,
      recentOutputs: [],
      inheritedSources: outputs,
    }).blocked,
    true,
    '继承能力在场时父代 task 也算泄漏源',
  );
});

test('RbacPolicy：未知角色/未登记工具/治理类/写类/未登记效果全部 fail-closed', () => {
  const policy = new RbacPolicy({ toolCatalog: [TOOL_NAMES.readFile, TOOL_NAMES.writeFile, TOOL_NAMES.rollback, 'mcp_custom'] });
  const unknownRole = policy.decide('nobody' as RoleName, callOf(TOOL_NAMES.readFile));
  assert.equal(unknownRole.allow, false);
  assert.equal(codeOf(unknownRole), 'unknown-role');
  assert.equal(codeOf(policy.decide('viewer', callOf('not-registered'))), 'tool-not-registered');
  assert.equal(codeOf(policy.decide('viewer', callOf(TOOL_NAMES.rollback))), 'governance-tool');
  assert.equal(codeOf(policy.decide('viewer', callOf(TOOL_NAMES.writeFile))), 'mutating-denied');
  assert.equal(policy.decide('editor', callOf(TOOL_NAMES.writeFile)).allow, true);
  assert.equal(policy.decide('admin', callOf(TOOL_NAMES.rollback)).allow, true);
  assert.equal(policy.decide('viewer', callOf(TOOL_NAMES.readFile)).allow, true);
});

test('RbacPolicy：只读角色对「已登记但非内核工具」按写类处理；allow 清单不含时拒绝', () => {
  const custom = new RbacPolicy({
    toolCatalog: ['mcp_custom', TOOL_NAMES.readFile, TOOL_NAMES.grep],
    roles: {
      viewer: { allow: ['*'], mutating: false },
      scoped: { allow: [TOOL_NAMES.readFile], mutating: true },
    } as unknown as Readonly<Record<RoleName, RoleSpec>>,
  });
  assert.equal(codeOf(custom.decide('viewer', callOf('mcp_custom'))), 'mutating-denied');
  assert.equal(codeOf(custom.decide('scoped' as RoleName, callOf(TOOL_NAMES.grep))), 'not-in-allowlist');
  assert.equal(custom.decide('scoped' as RoleName, callOf(TOOL_NAMES.readFile)).allow, true);
});

test('RbacPolicy：工具清单提供器每次求值、同一数组走缓存；describe 展示 deny 并去重', () => {
  let calls = 0;
  const names = [TOOL_NAMES.readFile, TOOL_NAMES.writeFile];
  const policy = new RbacPolicy({
    toolCatalog: () => {
      calls += 1;
      return names;
    },
  });
  assert.equal(policy.decide('viewer', callOf(TOOL_NAMES.readFile)).allow, true);
  assert.equal(policy.decide('viewer', callOf(TOOL_NAMES.readFile)).allow, true);
  assert.equal(calls, 2, '提供器按需重新求值');
  const described = policy.describe('viewer');
  assert.deepEqual(described.allow, ['*']);
  assert.ok(described.deny.includes(TOOL_NAMES.rollback));
  assert.ok(described.deny.includes(TOOL_NAMES.writeFile));
  assert.deepEqual(policy.describe('unknown' as RoleName), { allow: [], deny: [] });
});

test('RbacPolicy：缺省工具清单取内核工具表，admin 对内核工具全放行', () => {
  const policy = new RbacPolicy();
  assert.equal(policy.decide('admin', callOf(TOOL_NAMES.readFile)).allow, true);
  assert.equal(codeOf(policy.decide('viewer', callOf(TOOL_NAMES.writeFile))), 'mutating-denied');
});

test('ServerAuthGuard：公开探针免鉴权；Origin/Host 非字符串与坏 Origin 一律拒绝', () => {
  const guard = new ServerAuthGuard('tok');
  assert.equal(guard.verify(requestOf('/healthz', {})), true);
  assert.equal(guard.verify(requestOf('/readyz?x=1', {})), true);
  assert.equal(
    guard.verify(requestOf('/api', { origin: ['http://127.0.0.1'] as unknown as string, host: '127.0.0.1' })),
    false,
  );
  assert.equal(
    guard.verify(requestOf('/api', { origin: 'not a url', host: '127.0.0.1' })),
    false,
  );
  assert.equal(
    guard.verify(requestOf('/api', { origin: 'http://evil.example', host: '127.0.0.1', authorization: 'Bearer tok' })),
    false,
  );
  assert.equal(
    guard.verify(requestOf('/api', { host: ['127.0.0.1'] as unknown as string, authorization: 'Bearer tok' })),
    false,
  );
  assert.equal(
    guard.verify(requestOf('/api', { host: 'http://bad host', authorization: 'Bearer tok' })),
    false,
  );
  assert.equal(
    guard.verify(requestOf('/api', { host: 'a:b:c', authorization: 'Bearer tok' })),
    false,
    '无法解析的 Host 头 fail-closed',
  );
});

test('ServerAuthGuard：显式 Origin/Host 白名单（精确与 *）', () => {
  const exact = new ServerAuthGuard('tok', ['https://app.example.com'], ['lan.example']);
  assert.equal(
    exact.verify(requestOf('/api', {
      origin: 'https://app.example.com',
      host: 'lan.example',
      authorization: 'Bearer tok',
    })),
    true,
  );
  assert.equal(new ServerAuthGuard('tok', ['*'], ['*']).verify(requestOf('/api', {
    origin: 'https://any.example',
    host: 'any.example',
    authorization: 'Bearer tok',
  })), true);
});

test('ServerAuthGuard：query token、cookie token 与 allowQueryToken=false', () => {
  const guard = new ServerAuthGuard('tok');
  assert.equal(guard.verify(requestOf('/api?token=tok', { host: '127.0.0.1' })), true);
  assert.equal(
    guard.verify(requestOf('/api?token=tok', { host: '127.0.0.1' }), false),
    false,
    '关闭 query token 后不得再用 URL 令牌',
  );
  assert.equal(
    guard.verify(requestOf('/api', {
      host: '127.0.0.1',
      cookie: `other=1; ${ServerAuthGuard.COOKIE_NAME}=tok`,
    })),
    true,
  );
  assert.equal(
    guard.verify(requestOf('/api', { host: '127.0.0.1', cookie: 'other=1' })),
    false,
  );
  assert.equal(
    guard.verify(requestOf('/api', { host: '127.0.0.1', cookie: 'broken' })),
    false,
  );
  assert.equal(
    guard.verify(requestOf('/api', { host: '127.0.0.1', authorization: 'Basic tok' })),
    false,
  );
  assert.equal(
    guard.verify(requestOf('/api', { host: '127.0.0.1', authorization: 'Bearer wrong' })),
    false,
  );
  assert.equal(
    guard.verify(requestOf('/api?other=1', { host: '127.0.0.1', authorization: 'Bearer tok' })),
    true,
  );
  assert.equal(
    new ServerAuthGuard().verify(requestOf('/api', { host: '127.0.0.1' })),
    true,
    '未启用令牌时回环请求直接放行',
  );
});

test('ServerAuthGuard：绑定裁决 / Host 白名单翻译 / 令牌与 cookie 生成', () => {
  assert.deepEqual(ServerAuthGuard.bindHostAllowList('0.0.0.0'), ['*']);
  assert.deepEqual(ServerAuthGuard.bindHostAllowList('::'), ['*']);
  assert.deepEqual(ServerAuthGuard.bindHostAllowList('[::]'), ['*']);
  assert.deepEqual(ServerAuthGuard.bindHostAllowList(' LAN.Example '), ['lan.example']);

  assert.equal(ServerAuthGuard.isLoopback('[::1]'), true);
  assert.equal(ServerAuthGuard.isLoopback('localhost'), true);
  assert.equal(ServerAuthGuard.isLoopback('10.0.0.1'), false);

  assert.doesNotThrow(() => ServerAuthGuard.assertBindSafe('127.0.0.1'));
  assert.doesNotThrow(() => ServerAuthGuard.assertBindSafe('0.0.0.0', 'tok'));
  assert.throws(() => ServerAuthGuard.assertBindSafe('0.0.0.0', '   '), /非回环绑定必须配令牌/u);

  assert.equal(ServerAuthGuard.generateToken().length, 64);
  assert.match(ServerAuthGuard.cookieHeader('abc'), /^attestkern_serve_token=abc; Path=\/; HttpOnly; SameSite=Strict$/u);
  assert.equal(new ServerAuthGuard('').enabled, false);
  assert.equal(new ServerAuthGuard(' x ').enabled, true);
});
