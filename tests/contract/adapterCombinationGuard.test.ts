/** 安全组合裁决契约：危险组合构造期拒绝、逃生门口令、装饰链穿透、安全组合零干扰。 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { AdapterCombinationGuard, AttestKernel } from '../../src/embed.ts';
import type { ApprovalDecision, ApprovalPort } from '../../src/contracts/public.ts';
import {
  AutoApproval,
  ConfigFactory,
  DenyApproval,
  MemoryStorage,
  MockModel,
  PassthroughSandbox,
  SilentEventPort,
} from '../../src/index.ts';
import type { AttestError } from '../../src/contracts/public.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const workspace = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-combo-'));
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
      (error as AttestError).code === 'CONFIG_ERROR' &&
      /安全组合拒绝/.test((error as Error).message) &&
      /approvals='auto'/.test((error as Error).message) &&
      /sandbox='passthrough'/.test((error as Error).message),
    '放权审批 × 直通沙箱必须在装配期被拒绝，而不是静默起跑',
  );
});

test('S1-2：显式 ACK 口令放行同一组合（逃生门是固定字符串而非布尔）', async () => {
  const root = workspace();
  const kernel = await AttestKernel.create({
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

test('S1-6：approvalCache / 校准装饰不得绕过裁决（穿透装饰链看真正的裁决者）', () => {
  const root = workspace();
  assert.throws(
    () =>
      ConfigFactory.build({
        ...baseInput(root),
        approvals: new AutoApproval(),
        sandbox: new PassthroughSandbox(),
        approvalCache: true,
      }),
    /安全组合拒绝/,
    'AutoApproval + approvalCache × PassthroughSandbox 仍必须被拒',
  );
  assert.throws(
    () =>
      ConfigFactory.build({
        ...baseInput(root),
        approvals: new AutoApproval(),
        sandbox: new PassthroughSandbox(),
        approvalCache: true,
        calibratedAutonomy: { enabled: true },
      }),
    /安全组合拒绝/,
    '两层装饰叠加也不得逃过裁决',
  );
});

test('S1-7：装饰链上的安全内层不误伤（DenyApproval + approvalCache × PassthroughSandbox 照常装配）', () => {
  const root = workspace();
  const config = ConfigFactory.build({
    ...baseInput(root),
    approvals: new DenyApproval(),
    sandbox: new PassthroughSandbox(),
    approvalCache: true,
  });
  assert.equal(config.approvals?.name, 'cached', '拒绝型审批被缓存装饰后仍应放行装配');
});

/** 最小装饰器：最外层暴露 name/decide，内层经 delegate 透出（模拟缓存/校准包装）。 */
class NamedApproval implements ApprovalPort {
  public constructor(
    public readonly name: string,
    private readonly delegatePort?: ApprovalPort,
  ) {}
  public async decide(): Promise<ApprovalDecision> {
    return 'allow';
  }
  /** 内层端口（供装饰链穿透）。 */
  public get delegate(): ApprovalPort | undefined {
    return this.delegatePort;
  }
}

test('S1-8：装饰链超过穿透上限时 fail-closed 拒绝（无法判定内层即不安全）', () => {
  const root = workspace();
  // 10 层包装（超过 MAX_DECORATOR_DEPTH=8），最内层才是 auto。
  let chain: ApprovalPort = new AutoApproval();
  for (let depth = 0; depth < 10; depth += 1) {
    chain = new NamedApproval(`layer-${String(depth)}`, chain);
  }
  assert.throws(
    () => ConfigFactory.build({ ...baseInput(root), approvals: chain, sandbox: new PassthroughSandbox() }),
    (error: unknown) =>
      (error as AttestError).code === 'CONFIG_ERROR' && /装饰链超过/u.test((error as Error).message),
  );
});

test('S1-9：内层端口形状非法时不误判（delegate 指向缺 name/decide 的对象）', () => {
  const root = workspace();
  const broken = {
    name: 'custom',
    decide: async (): Promise<ApprovalDecision> => 'deny',
    delegate: { name: 'auto' },
  } as unknown as ApprovalPort;
  assert.doesNotThrow(
    () => ConfigFactory.build({ ...baseInput(root), approvals: broken, sandbox: new PassthroughSandbox() }),
    '结构不完整的内层不应被当成审批端口',
  );
});

test('S1-10：行为自述缺席时仍按端口名兜底识别放权审批（2026-12-12 CR P1-1）', () => {
  const root = workspace();
  // 第三方端口可能没实现 `permitsEverything`（可选字段）；名字 'auto' 的历史口径不得失效。
  const named = new NamedApproval('auto');
  assert.equal((named as ApprovalPort).permitsEverything, undefined);
  assert.throws(
    () => ConfigFactory.build({ ...baseInput(root), approvals: named, sandbox: new PassthroughSandbox() }),
    /安全组合拒绝/u,
  );
});

