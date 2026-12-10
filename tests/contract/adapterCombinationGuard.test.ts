/**
 * 安全组合裁决契约（S1，2026-12-10 审计）。
 *
 * 判据（`AdapterCombinationGuard`）：
 * 1. `AutoApproval × PassthroughSandbox` 走 `ConfigFactory.build` / `OmniKernel.create` 必须**构造期抛错**
 *    （fail-closed：宁可不起跑，也不静默拿到「无审批 + 无隔离」的双无组合）；
 * 2. 同一组合显式传 `riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE` 即放行（逃生门是
 *    固定字符串口令，不是布尔——防止「顺手 true」）；
 * 3. 安全组合（`AutoApproval × landlock-name` / `DenyApproval × PassthroughSandbox`）零干扰放行；
 * 4. 错误消息必须点名三个修正方式之一（可操作），且带机读码 CONFIG_ERROR。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { AdapterCombinationGuard, OmniKernel } from '../../src/embed.ts';
import {
  AutoApproval,
  ConfigFactory,
  DenyApproval,
  MemoryStorage,
  MockModel,
  PassthroughSandbox,
  SilentEventPort,
} from '../../src/index.ts';
import type { OmniError } from '../../src/omniError.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const workspace = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'omni-combo-'));
  roots.push(root);
  return root;
};

const baseInput = (root: string) => ({
  workspaceRoot: root,
  maxSteps: 1,
  model: new MockModel(),
  storage: new MemoryStorage(),
  events: new SilentEventPort(),
});

test('S1-1：AutoApproval × PassthroughSandbox 经 ConfigFactory 构造期即拒（fail-closed）', () => {
  const root = workspace();
  assert.throws(
    () =>
      ConfigFactory.build({
        ...baseInput(root),
        approvals: new AutoApproval(),
        sandbox: new PassthroughSandbox(),
      }),
    (error: unknown) =>
      (error as OmniError).code === 'CONFIG_ERROR' &&
      /安全组合拒绝/.test((error as Error).message) &&
      /approvals='auto'/.test((error as Error).message) &&
      /sandbox='passthrough'/.test((error as Error).message),
    '放权审批 × 直通沙箱必须在装配期被拒绝，而不是静默起跑',
  );
});

test('S1-2：显式 ACK 口令放行同一组合（逃生门是固定字符串而非布尔）', async () => {
  const root = workspace();
  const kernel = await OmniKernel.create({
    ...baseInput(root),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: false,
    receipts: false,
    maxSteps: 1,
  });
  try {
    const caps = kernel.capabilities();
    assert.ok(caps !== undefined, '显式承认风险后内核可正常装配');
  } finally {
    await kernel.close();
  }
});

test('S1-3：逃生门口令错误（任意其它值）仍拒绝', () => {
  const root = workspace();
  assert.throws(
    () =>
      ConfigFactory.build({
        ...baseInput(root),
        approvals: new AutoApproval(),
        sandbox: new PassthroughSandbox(),
        riskAcknowledgement: 'true' as unknown as 'unsafe-adapter-combination',
      }),
    /安全组合拒绝/,
    '布尔式「随手 true」逃生门必须无效：只有固定口令 ACK_UNSAFE 才放行',
  );
});

test('S1-4：安全组合零干扰（DenyApproval × PassthroughSandbox 缺省拒绝语义不受影响）', () => {
  const root = workspace();
  const config = ConfigFactory.build({
    ...baseInput(root),
    approvals: new DenyApproval(),
    sandbox: new PassthroughSandbox(),
  });
  assert.equal(config.approvals?.name, 'deny', 'deny 审批原样透传，组合裁决不改变安全组合');
});

test('S1-5：错误消息包含全部三个可操作修正方式', () => {
  const root = workspace();
  try {
    ConfigFactory.build({
      ...baseInput(root),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
    });
    assert.fail('必须抛出');
  } catch (error) {
    const message = (error as Error).message;
    assert.match(message, /不传 approvals/, '修正方式 ① 缺省 DenyApproval');
    assert.match(message, /OS 级沙箱/, '修正方式 ② 注入隔离沙箱');
    assert.match(message, new RegExp(AdapterCombinationGuard.ACK_UNSAFE), '修正方式 ③ 显式风险承认');
  }
});
