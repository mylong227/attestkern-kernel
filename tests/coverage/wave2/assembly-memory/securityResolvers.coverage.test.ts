/**
 * 覆盖补测：`security/` 三个纯领域类——生效模式解析 / 沙箱拒绝归因 / 来源追踪。
 *
 * 全部无 IO、无时钟、无网络：输入即事件/失败形状/工具输出。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  EnforcementModeResolver,
  type EnforcementMode,
} from '../../../../src/kernel/core/turn/enforcementModeResolver.ts';
import { SandboxDenial } from '../../../../src/kernel/security/sandboxDenial.ts';
import { ProvenanceTracker } from '../../../../src/kernel/core/session/provenanceTracker.ts';
import type { RuntimeFailure } from '../../../../src/contracts/ports/runtime/sandboxDenial/runtimeFailure.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';

const failureOf = (extra: Partial<RuntimeFailure>): RuntimeFailure => ({ ...extra });

test('EnforcementModeResolver.modeOf：布尔兼容 / 合法字符串 / 未知字符串 fail-closed', () => {
  assert.equal(EnforcementModeResolver.modeOf(true), 'enforce');
  assert.equal(EnforcementModeResolver.modeOf(false), 'off');
  assert.equal(EnforcementModeResolver.modeOf(undefined), 'off');
  for (const mode of EnforcementModeResolver.MODES) {
    assert.equal(EnforcementModeResolver.modeOf(mode), mode);
  }
  assert.throws(() => EnforcementModeResolver.modeOf('block'), /未知的生效模式/);
  assert.throws(() => EnforcementModeResolver.modeOf(''), /未知的生效模式/);
});

test('EnforcementModeResolver：observes / applies / 处置矩阵 / CLI 归一', () => {
  assert.equal(EnforcementModeResolver.observes('off'), false);
  assert.equal(EnforcementModeResolver.observes('shadow'), true);
  assert.equal(EnforcementModeResolver.observes('enforce'), true);
  assert.equal(EnforcementModeResolver.applies('off'), false);
  assert.equal(EnforcementModeResolver.applies('shadow'), false);
  assert.equal(EnforcementModeResolver.applies('enforce'), true);

  const modes: readonly EnforcementMode[] = ['off', 'shadow', 'enforce'];
  for (const mode of modes) {
    assert.equal(
      EnforcementModeResolver.resolveInjectionDisposition(mode, true, undefined),
      mode === 'enforce' ? 'block' : 'shadow',
    );
  }
  assert.equal(EnforcementModeResolver.resolveInjectionDisposition('enforce', true, 'observe'), 'block');
  assert.equal(EnforcementModeResolver.resolveInjectionDisposition('enforce', false, 'observe'), 'observe');
  assert.equal(EnforcementModeResolver.resolveInjectionDisposition('enforce', false, undefined), 'block');
  assert.equal(EnforcementModeResolver.resolveInjectionDisposition('shadow', false, 'observe'), 'shadow');

  assert.equal(EnforcementModeResolver.fromCliArgs('off', true), 'off');
  assert.equal(EnforcementModeResolver.fromCliArgs(undefined, true), 'enforce');
  assert.equal(EnforcementModeResolver.fromCliArgs(undefined, false), 'shadow');
  assert.equal(EnforcementModeResolver.fromCliArgs(undefined, undefined), 'shadow');
});

test('SandboxDenial.isLikelySandboxDenied：星标签名 / 信号强杀 / 普通错误', () => {
  assert.equal(SandboxDenial.isLikelySandboxDenied(failureOf({ stderr: 'Operation not permitted' })), true);
  assert.equal(SandboxDenial.isLikelySandboxDenied(failureOf({ message: 'EACCES: permission denied' })), true);
  assert.equal(SandboxDenial.isLikelySandboxDenied(failureOf({ stderr: 'Access is denied.' })), true);
  assert.equal(SandboxDenial.isLikelySandboxDenied(failureOf({ message: 'sandbox violation' })), true);
  assert.equal(SandboxDenial.isLikelySandboxDenied(failureOf({ stderr: 'seccomp blocked' })), true);
  assert.equal(SandboxDenial.isLikelySandboxDenied(failureOf({ message: 'ptrace denied' })), true);
  assert.equal(SandboxDenial.isLikelySandboxDenied(failureOf({ stderr: 'Text file busy' })), true);
  assert.equal(SandboxDenial.isLikelySandboxDenied(failureOf({ signal: 'SIGSYS' })), true);
  assert.equal(SandboxDenial.isLikelySandboxDenied(failureOf({ signal: 'SIGKILL' })), true);
  assert.equal(SandboxDenial.isLikelySandboxDenied(failureOf({ message: 'command not found', signal: 'SIGTERM' })), false);
  assert.equal(SandboxDenial.isLikelySandboxDenied(failureOf({})), false);
});

test('SandboxDenial.classifyDenial：network > os > other', () => {
  assert.equal(SandboxDenial.classifyDenial(failureOf({ stderr: 'connect ECONNREFUSED 127.0.0.1:9' })), 'network');
  assert.equal(SandboxDenial.classifyDenial(failureOf({ message: 'Network is unreachable' })), 'network');
  assert.equal(SandboxDenial.classifyDenial(failureOf({ stderr: 'getaddrinfo ENOTFOUND' })), 'network');
  assert.equal(SandboxDenial.classifyDenial(failureOf({ message: 'curl: (7) failed' })), 'network');
  assert.equal(SandboxDenial.classifyDenial(failureOf({ stderr: 'permission denied' })), 'os');
  assert.equal(SandboxDenial.classifyDenial(failureOf({ signal: 'SIGKILL' })), 'os');
  assert.equal(SandboxDenial.classifyDenial(failureOf({ stderr: 'something else' })), 'other');
});

const eventOf = (type: SessionEvent['type'], payload: unknown, id = 'e'): SessionEvent => ({
  id,
  type,
  sessionId: 'session-h',
  timestamp: '2026-01-01T00:00:00.000Z',
  payload,
});

test('ProvenanceTracker.fromEvents：只收不可信工具（web_fetch/web_search/mcp_ 前缀）的成功输出', () => {
  const events: SessionEvent[] = [
    eventOf('tool_call', { callId: 'c1', name: 'web_fetch' }, 'e1'),
    eventOf('tool_call', { callId: 'c2', name: 'read_file' }, 'e2'),
    eventOf('tool_call', { callId: 'c3', name: 'mcp_demo_search' }, 'e3'),
    eventOf('tool_call', { callId: 'c4', name: 'web_search' }, 'e4'),
    eventOf('tool_call', { callId: 'c5', name: 'web_fetch' }, 'e5'),
    eventOf('tool_result', { callId: 'c1', ok: true, output: 'untrusted snippet from the web' }, 'e6'),
    eventOf('tool_result', { callId: 'c2', ok: true, output: 'local file content is trusted' }, 'e7'),
    eventOf('tool_result', { callId: 'c3', ok: true, output: 'remote mcp output is untrusted' }, 'e8'),
    eventOf('tool_result', { callId: 'c4', ok: true, output: 'search result text untrusted' }, 'e9'),
    eventOf('tool_result', { callId: 'c5', ok: false, output: 'failed output ignored' }, 'e10'),
    eventOf('tool_result', { callId: 'missing', ok: true, output: 'unknown call ignored' }, 'e11'),
    eventOf('tool_result', { callId: 'c1', ok: true, output: 42 }, 'e12'),
    eventOf('assistant', { text: 'not a tool result' }, 'e13'),
  ];
  const tracker = ProvenanceTracker.fromEvents(events);
  assert.equal(tracker.isTainted('untrusted snippet from the web'), true);
  assert.equal(tracker.isTainted('remote mcp output is untrusted'), true);
  assert.equal(tracker.isTainted('search result text untrusted'), true);
  assert.equal(tracker.isTainted('local file content is trusted'), false);
  assert.equal(tracker.isTainted('failed output ignored'), false);
});

test('ProvenanceTracker.observe：短片段忽略、长片段截断、多行存 JSON 转义形态、总量有界', () => {
  const tracker = new ProvenanceTracker();
  assert.equal(tracker.isTainted('anything'), false, '空 tracker 恒不命中');
  tracker.observe('short');
  assert.equal(tracker.isTainted('short'), false, '过短片段不记（避免误报）');

  const multiLine = `${'a'.repeat(30)}\nsecond line\nthird line`;
  tracker.observe(multiLine);
  assert.equal(tracker.isTainted(multiLine), true);
  assert.equal(tracker.isTainted(JSON.stringify(multiLine)), true, 'JSON 转义形态也应命中');
  assert.equal(tracker.isTainted({ nested: multiLine }), true, '对象参数按 JSON.stringify 匹配');

  const long = 'b'.repeat(400);
  tracker.observe(long);
  assert.equal(tracker.isTainted(long), true);
  assert.equal(tracker.isTainted('b'.repeat(241)), true, '超过 240 字符的片段按前缀匹配');
  assert.equal(tracker.isTainted('c'.repeat(400)), false);

  // 片段集合有界：超过 128 段后最早的一批被淘汰。
  const bounded = new ProvenanceTracker();
  for (let index = 0; index < 200; index += 1) {
    bounded.observe(`snippet-${String(index).padStart(4, '0')}-padding-text`);
  }
  assert.equal(bounded.isTainted('snippet-0000-padding-text'), false, '最旧片段应被淘汰');
  assert.equal(bounded.isTainted('snippet-0199-padding-text'), true);
});
