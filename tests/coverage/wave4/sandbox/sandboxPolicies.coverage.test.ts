/**
 * 沙箱注册表与策略族覆盖率补测（wave4 / sandbox）。
 *
 * 覆盖 `SandboxManager` 的 profile 映射（未知 profile fail-closed，绝不回落直通）以及
 * `Passthrough / Unsupported / Policy / Restricted / CommandPolicy` 的判定矩阵。
 * 这些后端是纯 TS 策略，不触碰任何 OS 沙箱：`bwrap`/`seatbelt`/`landlock`/`container`
 * 只做构造（探测发生在首次用时，且本文件不断言其可用性）。
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { ErrorCode } from '../../../../src/contracts/errors/attestError.ts';
import type { SandboxAction } from '../../../../src/contracts/ports/runtime/sandbox/sandboxAction.ts';
import type { SandboxProfile } from '../../../../src/contracts/ports/runtime/sandbox/sandboxProfile.ts';
import { CommandPolicy } from '../../../../src/kernel/adapters/sandbox/commandPolicy.ts';
import { DangerousCommands } from '../../../../src/kernel/adapters/sandbox/dangerousCommands.ts';
import { EgressBlockedError } from '../../../../src/kernel/adapters/sandbox/egressBlockedError.ts';
import { HostCommandBuilder } from '../../../../src/kernel/adapters/sandbox/hostCommandBuilder.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { PolicySandbox } from '../../../../src/kernel/adapters/sandbox/policySandbox.ts';
import { RestrictedSandbox } from '../../../../src/kernel/adapters/sandbox/restrictedSandbox.ts';
import { SandboxManager } from '../../../../src/kernel/adapters/sandbox/sandboxManager.ts';
import { UnsupportedSandbox } from '../../../../src/kernel/adapters/sandbox/unsupportedSandbox.ts';
import { TempWorkspace } from './sandboxTestKit.ts';

const workspaces = new TempWorkspace();

afterEach(() => {
  workspaces.cleanup();
});

const actionOf = (kind: SandboxAction['kind'], target: string): SandboxAction => ({ kind, target });
const unknownAction = { kind: 'network', target: 'x' } as unknown as SandboxAction;

test('SandboxManager：每个 profile 映射到如实对应的后端', () => {
  const workspace = workspaces.create('manager-profiles');
  const manager = new SandboxManager(workspace);
  const expected: readonly (readonly [SandboxProfile, string])[] = [
    ['passthrough', 'passthrough'],
    ['policy', 'policy'],
    ['restricted', 'restricted'],
    ['windows-native', 'windows-native'],
    ['landlock', 'linux-landlock'],
    ['bwrap', 'linux-bwrap'],
    ['unshare', 'linux-unshare'],
    ['seatbelt', 'macos-seatbelt'],
    ['wsl-bwrap', 'wsl-bwrap'],
    ['container', 'container'],
  ];
  for (const [profile, backend] of expected) {
    assert.equal(manager.build(profile).name, backend, `${profile} 必须映射到 ${backend}`);
  }
  assert.equal(SandboxManager.EXECUTION_UNWIRED.size, 0);
  assert.equal(SandboxManager.isExecutionUnwired('bwrap'), false);
});

test('SandboxManager：未知 profile 返回 UnsupportedSandbox（fail-closed，不回退直通）', async () => {
  const manager = new SandboxManager(workspaces.create('manager-unknown'));
  const unknown = manager.build('does-not-exist' as SandboxProfile);
  assert.equal(unknown.name, 'does-not-exist');
  const decided = await unknown.check(actionOf('command', 'ls'));
  assert.equal(decided.allowed, false);
  assert.equal(decided.category, 'os');
  assert.match(String(decided.reason), /平台不支持的沙箱后端/u);
  assert.match(String(decided.reason), /未知沙箱 profile/u);
});

test('SandboxManager：register 可替换工厂（延迟实例化）', () => {
  const manager = new SandboxManager(workspaces.create('manager-register'));
  manager.register('policy', () => new UnsupportedSandbox('policy', '测试替换'));
  assert.equal(manager.build('policy').name, 'policy');
  assert.equal(manager.build('passthrough').constructor, PassthroughSandbox);
});

test('PassthroughSandbox：恒放行', async () => {
  const sandbox = new PassthroughSandbox();
  assert.equal(sandbox.name, 'passthrough');
  assert.deepEqual(await sandbox.check(actionOf('command', 'rm -rf /')), { allowed: true });
  assert.deepEqual(await sandbox.check(unknownAction), { allowed: true });
});

test('PolicySandbox：危险命令（含可行动提示）与工作区路径白名单', async () => {
  const workspace = workspaces.create('policy-basic');
  const outside = workspaces.create('policy-outside');
  const sandbox = new PolicySandbox({ workspaceRoot: workspace });
  assert.equal(sandbox.name, 'policy');

  const recursive = await sandbox.check(actionOf('command', 'rm -rf /'));
  assert.equal(recursive.allowed, false);
  assert.equal(recursive.category, 'command');
  assert.match(String(recursive.reason), /^命中危险命令规则: /u);
  assert.match(String(recursive.reason), /删除请用专用工具/u);

  const interpreter = await sandbox.check(actionOf('command', 'node -e "process.exit(0)"'));
  assert.equal(interpreter.allowed, false);
  assert.match(String(interpreter.reason), /解释器 -e\/-c/u);

  assert.deepEqual(await sandbox.check(actionOf('command', 'ls -la')), { allowed: true });
  assert.deepEqual(await sandbox.check(actionOf('file_write', join(workspace, 'a.txt'))), {
    allowed: true,
  });
  const escape = await sandbox.check(actionOf('file_write', join(outside, 'a.txt')));
  assert.equal(escape.allowed, false);
  assert.equal(escape.category, 'path');
  assert.match(String(escape.reason), /路径越界/u);
});

test('PolicySandbox：allowCommands=false 时命令一律 os 类拒绝；extraPatterns 生效', async () => {
  const workspace = workspaces.create('policy-options');
  const sandbox = new PolicySandbox({
    workspaceRoot: workspace,
    allowCommands: false,
    extraPatterns: [/\bcurl\b/u],
  });
  const denied = await sandbox.check(actionOf('command', 'ls'));
  assert.equal(denied.allowed, false);
  assert.equal(denied.category, 'os');
  assert.match(String(denied.reason), /默认禁用命令执行/u);
  assert.deepEqual(await sandbox.check(actionOf('file_read', join(workspace, 'a.txt'))), {
    allowed: true,
  });

  const allowCommands = new PolicySandbox({
    workspaceRoot: workspace,
    extraPatterns: [/\bcurl\b/u],
  });
  const curl = await allowCommands.check(actionOf('command', 'curl https://example.com'));
  assert.equal(curl.allowed, false);
  assert.match(String(curl.reason), /\\bcurl\\b/u);
});

test('PolicySandbox：rescope 换根后按新根判路径', async () => {
  const parent = workspaces.create('policy-parent');
  const child = join(parent, 'child');
  const sandbox = new PolicySandbox({ workspaceRoot: parent, extraPatterns: [/secret/u] });
  const scoped = sandbox.rescope(child);
  assert.equal(scoped.name, 'policy');
  assert.equal((await scoped.check(actionOf('file_write', join(parent, 'out.txt')))).allowed, false);
  assert.equal((await scoped.check(actionOf('file_write', join(child, 'ok.txt')))).allowed, true);
  assert.equal((await scoped.check(actionOf('command', 'echo secret'))).allowed, false);
});

test('RestrictedSandbox：网络工具归 network，其它危险命令归 command，且无政策提示', async () => {
  const workspace = workspaces.create('restricted-basic');
  const sandbox = new RestrictedSandbox({ workspaceRoot: workspace });
  assert.equal(sandbox.name, 'restricted');

  const network = await sandbox.check(actionOf('command', 'curl https://example.com'));
  assert.equal(network.allowed, false);
  assert.equal(network.category, 'network');
  assert.match(String(network.reason), /^受限沙箱命中规则: /u);

  const privilege = await sandbox.check(actionOf('command', 'sudo ls'));
  assert.equal(privilege.allowed, false);
  assert.equal(privilege.category, 'command');

  const clone = await sandbox.check(actionOf('command', 'git clone https://example.com/x.git'));
  assert.equal(clone.allowed, false);
  assert.equal(clone.category, 'command');

  const structural = await sandbox.check(actionOf('command', 'rm -f -r /'));
  assert.equal(structural.allowed, false);
  assert.equal(structural.category, 'command');
  assert.match(String(structural.reason), /rm\(recursive\+force\)/u);

  const interpreter = await sandbox.check(actionOf('command', 'node -e "1"'));
  assert.equal(interpreter.allowed, false);
  assert.equal(String(interpreter.reason).includes('；'), false, 'restricted 不追加政策提示');

  assert.deepEqual(await sandbox.check(actionOf('file_write', join(workspace, 'a.txt'))), {
    allowed: true,
  });
  const escape = await sandbox.check(actionOf('file_write', '/etc/passwd'));
  assert.equal(escape.allowed, false);
  assert.equal(escape.category, 'path');
});

test('RestrictedSandbox：extraPatterns 与 extraRules 均参与判定', async () => {
  const workspace = workspaces.create('restricted-extra');
  const sandbox = new RestrictedSandbox({
    workspaceRoot: workspace,
    extraPatterns: [/\bwget\b/u, /danger/u],
  });
  const wget = await sandbox.check(actionOf('command', 'wget https://example.com'));
  assert.equal(wget.allowed, false);
  assert.equal(wget.category, 'network');
  assert.equal((await sandbox.check(actionOf('command', 'echo danger'))).allowed, false);
});

test('CommandPolicy：规则表（字符串子串 / 正则 source）+ 结构层 + 路径层', async () => {
  const workspace = workspaces.create('command-policy');
  const policy = new CommandPolicy({
    workspaceRoot: workspace,
    reasonPrefix: '规则: ',
    extraRules: ['literal-word', /regex-rule/u],
    guidance: true,
    networkClassifier: (command) => command.includes('net'),
  });
  const literal = await policy.check(actionOf('command', 'echo LITERAL-WORD'));
  assert.equal(literal.allowed, false);
  assert.match(String(literal.reason), /规则: literal-word/u);

  const regex = await policy.check(actionOf('command', 'run regex-rule now'));
  assert.equal(regex.allowed, false);
  assert.match(String(regex.reason), /规则: regex-rule/u);

  const network = await policy.check(actionOf('command', 'net literal-word'));
  assert.equal(network.allowed, false);
  assert.equal(network.category, 'network');

  assert.deepEqual(await policy.check(actionOf('command', 'echo hello')), { allowed: true });
  assert.deepEqual(await policy.check(actionOf('file_read', join(workspace, 'a.txt'))), {
    allowed: true,
  });
  const escape = await policy.check(actionOf('file_read', '/etc/passwd'));
  assert.equal(escape.allowed, false);
  assert.equal(escape.category, 'path');
});

test('CommandPolicy：guidance 的两个分支与无提示分支', async () => {
  const workspace = workspaces.create('command-guidance');
  const policy = new CommandPolicy({
    workspaceRoot: workspace,
    reasonPrefix: '',
    guidance: true,
    extraRules: ['plain'],
  });
  const interpreter = await policy.check(actionOf('command', 'node -e "1"'));
  assert.match(String(interpreter.reason), /解释器 -e\/-c/u);
  const removal = await policy.check(actionOf('command', 'rm -rf /'));
  assert.match(String(removal.reason), /删除请用专用工具/u);
  const plain = await policy.check(actionOf('command', 'plain'));
  assert.equal(String(plain.reason), 'plain');
});

test('DangerousCommands：normalize 与短语/结构两层匹配', () => {
  const rules = new DangerousCommands();
  assert.ok(rules.defaults().includes('rm -rf'));
  assert.equal(rules.normalize(undefined), '');
  assert.equal(rules.normalize(42), '');
  assert.equal(rules.normalize('  RM   -RF  '), 'rm -rf');
  assert.equal(rules.normalize('a | sh'), 'a|sh');
  assert.equal(rules.normalize('a|  sh'), 'a|sh');

  assert.equal(rules.match('rm -rf /'), 'rm -rf');
  assert.equal(rules.match('RM -F -R /'), 'rm(recursive+force)');
  assert.equal(rules.match('rm -R -F /'), 'rm -r -f');
  assert.equal(rules.match('rm -r --force /'), 'rm(recursive+force)');
  assert.equal(rules.match('/bin/rm -f -r /'), 'rm(recursive+force)');
  assert.equal(rules.match('echo $(rm -f -r /)'), 'rm(recursive+force)');
  assert.equal(rules.match('`rm -f -r /`'), 'rm(recursive+force)');
  assert.equal(rules.match('x; rm -f -r /'), 'rm(recursive+force)');
  assert.equal(rules.match('rm -- -rf /'), null);
  assert.equal(rules.match('ls -la'), null);
  assert.equal(rules.match('echo hi', ['hi']), 'hi');
  assert.equal(rules.match('RM -F -R /'), 'rm(recursive+force)');
});

test('HostCommandBuilder：Windows argv 引号与 base64 传输片段', () => {
  assert.equal(HostCommandBuilder.quoteWindowsArg('plain'), '"plain"');
  assert.equal(HostCommandBuilder.quoteWindowsArg('a"b'), '"a\\"b"');
  assert.equal(HostCommandBuilder.quoteWindowsArg('C:\\path\\'), '"C:\\path\\\\"');
  assert.equal(HostCommandBuilder.quoteWindowsArg('a\\"b'), '"a\\\\\\"b"');
  assert.equal(HostCommandBuilder.quoteWindowsPath('C:\\a\\b'), 'C:\\a\\b');
  assert.equal(HostCommandBuilder.quoteWindowsPath('/a b'), '"/a b"');
  const invocation = HostCommandBuilder.posixScriptInvocation(`echo "a&b"`);
  const encoded = /^echo ([A-Za-z0-9+/=]+)\|base64 -d\|sh$/u.exec(invocation);
  assert.ok(encoded !== null);
  assert.equal(Buffer.from(encoded[1] as string, 'base64').toString('utf8'), 'echo "a&b"');
  assert.equal(/["'%&]/u.test(invocation), false, '片段不得含引号/百分号/与号');
});

test('EgressBlockedError：携带 EGRESS_BLOCKED 码与被拒 URL', () => {
  const error = new EgressBlockedError('拒绝外联', 'http://evil.test/');
  assert.equal(error.url, 'http://evil.test/');
  assert.equal(error.message, '拒绝外联');
  assert.equal(error.code, ErrorCode.EGRESS_BLOCKED);
  assert.equal(error.name, 'EgressBlockedError');
});
