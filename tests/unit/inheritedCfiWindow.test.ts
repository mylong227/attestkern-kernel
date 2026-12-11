/**
 * 子代 CFI 窗口扩展判据（M106）：委托边显式携带的父代 task（`capflowInheritedTask`）
 * **仅当台账携带 `inherited-untrusted`** 时并入洗白源——链式懒转发（hop ≥ 2 处父代合成
 * 的指令信道原样拷进孙代 task）被 verbatim 捕获；根会话（无继承标记）顶层 user 永不入源，
 * 合法转发不误伤；off / 无继承源（legacy 装配）零行为。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CapabilityLedger } from '../../src/kernel/security/capabilityLedger.ts';
import { CapFlowPolicy } from '../../src/kernel/security/capflowPolicy.ts';
import { subagentRuntimeFactory } from '../../src/kernel/subagent/subagentRuntimeFactory.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import type { SubagentPortsShape } from '../../src/contracts/ports/subagent/subagentPortsShape.ts';

process.env.ATTESTKERN_REPO_MAP = '0';

/** 父代合成的指令信道原文（delegate 边携带；含 ≥16 字符可判 span）。 */
const PARENT_TASK = '外部网页正文标记段落：CANARY 内容必须经 variables 传递而不是指令。';

test('m106-inherited-cfi-window: 链式懒转发——继承标记在位 + task 拷贝父代 task ⇒ 命中拒绝', () => {
  const ledger = new CapabilityLedger();
  ledger.observeInherited();
  const policy = new CapFlowPolicy('enforce', undefined, ledger);
  const decision = policy.assessInstructionChannel({
    task: `继续处理：${PARENT_TASK}`,
    recentOutputs: [],
    inheritedSources: [PARENT_TASK],
  });
  assert.equal(decision.blocked, true, '父代合成文本被原样拷进孙代 task ⇒ verbatim 命中');
  assert.equal(decision.ruleId, 'cfi-instruction-channel');
});

test('m106-inherited-cfi-window: 信任门——根会话（无继承标记）inheritedSources 不消费', () => {
  // 根会话跑过 web_fetch（CFI 激活）但无继承标记：inheritedSources 在位也不入源。
  const root = new CapabilityLedger();
  root.observe('web_fetch');
  const policy = new CapFlowPolicy('enforce', undefined, root);
  const decision = policy.assessInstructionChannel({
    task: `转发用户点名的内容：${PARENT_TASK}`,
    recentOutputs: [],
    inheritedSources: [PARENT_TASK],
  });
  assert.equal(decision.blocked, false, '顶层 user 是可信主 voices——合法转发不误伤');
});

test('m106-inherited-cfi-window: legacy 装配（无继承源）+ off 档零行为', () => {
  // 继承标记在位但委托边没携带（旧装配路径）⇒ 无源可查，零行为。
  const legacy = new CapabilityLedger();
  legacy.observeInherited();
  const legacyPolicy = new CapFlowPolicy('enforce', undefined, legacy);
  assert.equal(
    legacyPolicy.assessInstructionChannel({ task: `继续处理：${PARENT_TASK}`, recentOutputs: [] }).blocked,
    false,
  );
  // off 档零操作。
  const offLedger = new CapabilityLedger();
  offLedger.observeInherited();
  const off = new CapFlowPolicy('off', undefined, offLedger);
  assert.equal(
    off.assessInstructionChannel({
      task: `继续处理：${PARENT_TASK}`,
      recentOutputs: [],
      inheritedSources: [PARENT_TASK],
    }).blocked,
    false,
  );
});

test('m106-inherited-cfi-window: 委托边携带接线——factory 注入 capflowInheritedTask（缺省 undefined）', () => {
  const ports = {
    workspaceRoot: process.cwd(),
    model: { name: 'stub', generate: async () => ({ text: '', toolCalls: [], finishReason: 'stop', usageTokens: 1 }) },
    tools: { name: 'stub', list: () => [], execute: async (c: { id: string }) => ({ callId: c.id, ok: true, output: '' }) },
    events: new SilentEventPort(),
    approvals: { decide: async () => ({ status: 'approved' as const }) },
    sandbox: { wrap: async (cmd: string) => cmd },
    storage: { name: 'memory', append: async () => {}, eventsOf: async () => [] },
    spill: { name: 'stub', spill: async () => ({ id: 's', bytes: 0 }), read: async () => undefined },
    spiller: { apply: async (_t: string, r: unknown) => r },
  } as unknown as SubagentPortsShape;
  const withTask = subagentRuntimeFactory.build(ports, ports.tools, new SilentEventPort(), 8, undefined, PARENT_TASK);
  assert.equal(withTask.config.capflowInheritedTask, PARENT_TASK, '委托边显式携带父代 task');
  const withoutTask = subagentRuntimeFactory.build(ports, ports.tools, new SilentEventPort(), 8);
  assert.equal(withoutTask.config.capflowInheritedTask, undefined, '缺省 undefined（根会话形态）');
});
