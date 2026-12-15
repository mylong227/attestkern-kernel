import assert from 'node:assert/strict';
import { test } from 'vitest';
import { DoctorReportBuilder } from '../../src/kernel/composition/doctorReportBuilder.ts';
import type { AttestKernelCapabilities } from '../../src/kernel/bootstrap/attestKernelTypes/attestKernelCapabilities.ts';

const base: AttestKernelCapabilities = {
  workspaceRoot: '/workspace',
  model: 'deepseek-v4',
  storage: 'jsonl',
  tools: 3,
  skills: 0,
  longTermMemory: false,
  planMode: false,
  approvals: 'RuleApproval',
  sandbox: 'bwrap',
  egress: 'blocked',
  networkIsolation: {
    platform: 'linux', level: 'hard-block', basis: 'bwrap', osEnforced: true, limitations: [], canaryHint: '',
  },
  workbench: undefined,
  mcp: undefined,
  mcpServe: undefined,
  receipts: { issuerId: 'i', signed: true, anchored: true, persisted: true, certificates: false, count: 5 },
  embedding: true,
  semanticRecall: { requested: true, active: true },
  mediaStack: true,
  pluginStack: false,
  capabilityStack: false,
  evolution: false,
  native: false,
  telemetry: false,
  securityPosture: {
    promptInjectionGuard: 'enforce', provenanceGuard: 'enforce', intentPolicy: 'enforce',
    ctaMode: 'off', calibratedAutonomy: 'off', approval: 'RuleApproval', sandbox: 'bwrap',
    rbac: true, selfVerify: true, receiptsSigned: true, workbenchEnabled: false, workbenchToken: false,
  },
};

test('DoctorReportBuilder：健康能力集全绿，报告与 checks 同源', () => {
  const report = new DoctorReportBuilder(() => '2026-12-15T00:00:00Z').build(base);
  assert.equal(report.version, 1);
  assert.equal(report.generatedAt, '2026-12-15T00:00:00Z');
  assert.ok(report.checks.every((check) => check.severity === 'ok'));
  assert.ok(report.summary.includes('[ok] network-isolation'));
  assert.equal(report.summary, DoctorReportBuilder.format(report.checks));
});

test('DoctorReportBuilder：降级组合逐项报错并给出可执行提示', () => {
  const degraded: AttestKernelCapabilities = {
    ...base,
    model: 'mock',
    sandbox: 'passthrough',
    networkIsolation: {
      platform: 'win32', level: 'advisory', basis: 'mode=blocked', osEnforced: false,
      limitations: ['Windows 缺少 OS 级出口强制路由'], canaryHint: 'run canary',
    },
    receipts: undefined,
    semanticRecall: { requested: true, active: false },
    securityPosture: { ...base.securityPosture, workbenchEnabled: true, workbenchToken: false, promptInjectionGuard: 'off' },
  };
  const report = new DoctorReportBuilder().build(degraded);
  const byId = new Map(report.checks.map((check) => [check.id, check]));
  assert.equal(byId.get('model')?.severity, 'warning');
  assert.equal(byId.get('receipts')?.severity, 'warning');
  assert.equal(byId.get('network-isolation')?.severity, 'error');
  assert.equal(byId.get('sandbox')?.severity, 'warning');
  assert.equal(byId.get('semantic-recall')?.severity, 'error');
  assert.equal(byId.get('workbench')?.severity, 'warning');
  assert.equal(byId.get('security-posture')?.severity, 'warning');
  assert.ok(report.summary.includes('run canary'));
});
