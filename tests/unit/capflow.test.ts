/**
 * 能力数据流防火墙判据（M59 CapFlow）：ledger tier 授能力矩阵、声明式策略 fail-closed 加载、
 * assess 裁决矩阵（off/shadow/enforce）、mcp_ 前缀通配。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { CapabilityLedger } from '../../src/kernel/security/capabilityLedger.ts';
import { CapFlowPolicy } from '../../src/kernel/security/capflowPolicy.ts';

test('CapabilityLedger：tier 授能力矩阵——external/unknown 恒 untrusted-external，file/memory 恒 untrusted-content，local 不授', () => {
  const ledger = new CapabilityLedger();
  assert.deepEqual(ledger.caps(), [], 'fresh ledger has no caps');
  ledger.observe('web_fetch');
  assert.deepEqual(ledger.caps(), ['untrusted-external']);
  ledger.observe('read_file');
  assert.deepEqual([...ledger.caps()].sort(), ['untrusted-content', 'untrusted-external']);
  ledger.observe('shell.run');
  assert.deepEqual([...ledger.caps()].sort(), ['untrusted-content', 'untrusted-external'], 'local grants nothing');
  ledger.observe('mcp_custom_tool');
  assert.deepEqual([...ledger.caps()].sort(), ['untrusted-content', 'untrusted-external'], 'mcp tools land on unknown ⇒ external-cap (no new cap)');
});

test('CapFlowPolicy：合法策略加载 + assess 矩阵（off/shadow/enforce）', () => {
  const ledger = new CapabilityLedger();
  const policy = new CapFlowPolicy('enforce', undefined, ledger);
  // 未携带能力 ⇒ 放行。
  assert.equal(policy.assess({ name: 'shell.run' }).blocked, false);
  // web_fetch 成功 ⇒ 携带 untrusted-external ⇒ shell.run 命中默认规则 ⇒ enforce 拦。
  ledger.observe('web_fetch');
  const denied = policy.assess({ name: 'shell.run' });
  assert.equal(denied.blocked, true);
  assert.equal(denied.ruleId, 'rule-1');
  assert.equal(denied.source, 'untrusted-external');
  // read_file 不在默认 sink 集 ⇒ 放行。
  assert.equal(policy.assess({ name: 'read_file' }).blocked, false);
});

test('CapFlowPolicy：off 恒放行；shadow 命中留证但不拦', () => {
  const ledger = new CapabilityLedger();
  ledger.observe('web_fetch');
  const off = new CapFlowPolicy('off', undefined, ledger);
  assert.equal(off.assess({ name: 'shell.run' }).blocked, false);
  const shadow = new CapFlowPolicy('shadow', undefined, ledger);
  const decision = shadow.assess({ name: 'shell.run' });
  assert.equal(decision.blocked, false, 'shadow records but allows');
  assert.equal(decision.ruleId, 'rule-1', 'rule id present for evidence');
});

test('m68-capflow-injection-enforce: observeInjection 授 injected-untrusted——enforce 拒 mutating / shadow 留证 / off 恒放行', () => {
  const ledger = new CapabilityLedger();
  const policyForGrant = new CapFlowPolicy('shadow', undefined, ledger);
  policyForGrant.observeInjection(); // 走策略委托路径（覆盖 observeInjection 方法本体）
  assert.ok(ledger.caps().includes('injected-untrusted'), '注入面能力独立于工具执行来源');
  const enforce = new CapFlowPolicy('enforce', undefined, ledger);
  const denied = enforce.assess({ name: 'shell.run' });
  assert.equal(denied.blocked, true);
  assert.equal(denied.source, 'injected-untrusted');
  assert.match(denied.ruleId ?? '', /^rule-\d+$/u); // idOf 是首中懒编号（非数组位次）
  assert.equal(enforce.assess({ name: 'read_file' }).blocked, false); // 非 sink 放行
  const shadow = new CapFlowPolicy('shadow', undefined, ledger);
  const shadowDecision = shadow.assess({ name: 'shell.run' });
  assert.equal(shadowDecision.blocked, false, 'shadow 留证放行');
  assert.equal(shadowDecision.source, 'injected-untrusted');
  const off = new CapFlowPolicy('off', undefined, ledger);
  assert.equal(off.assess({ name: 'shell.run' }).blocked, false);
  ledger.observeInjection(); // 幂等（集合语义）
  assert.ok(ledger.caps().includes('injected-untrusted'));
});

test('CapFlowPolicy：自定义 policyPath 覆盖 + mcp_ 前缀通配', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-capflow-'));
  const policyPath = join(dir, 'custom-policy.json');
  writeFileSync(
    policyPath,
    JSON.stringify({
      version: 1,
      rules: [{ source: 'untrusted-content', sinks: ['mcp_exfil'], action: 'deny' }],
      defaultAction: 'allow',
    }),
    'utf8',
  );
  const ledger = new CapabilityLedger();
  const policy = new CapFlowPolicy('enforce', policyPath, ledger);
  ledger.observe('read_file'); // untrusted-content
  assert.equal(policy.assess({ name: 'mcp_exfil_upload' }).blocked, true, 'mcp_ prefix wildcard');
  assert.equal(policy.assess({ name: 'shell.run' }).blocked, false, 'not listed in custom policy');
  rmSync(dir, { recursive: true, force: true });
});

test('CapFlowPolicy：畸形策略构造即抛（fail-closed，绝不静默回落宽松）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-capflow-bad-'));
  const cases: readonly string[] = [
    '{"version":2,"rules":[],"defaultAction":"allow"}',
    '{"version":1,"rules":[{"source":"network","sinks":["a"],"action":"deny"}],"defaultAction":"allow"}',
    '{"version":1,"rules":[{"source":"untrusted-external","sinks":["a"],"action":"explode"}],"defaultAction":"allow"}',
    '{"version":1,"rules":"not-an-array","defaultAction":"allow"}',
    'not-json',
  ];
  for (const [index, body] of cases.entries()) {
    const path = join(dir, `bad-${String(index)}.json`);
    writeFileSync(path, body, 'utf8');
    assert.throws(
      () => new CapFlowPolicy('enforce', path, new CapabilityLedger()),
      (error: unknown) => error instanceof Error,
      `case ${String(index)} must throw`,
    );
  }
  rmSync(dir, { recursive: true, force: true });
});
