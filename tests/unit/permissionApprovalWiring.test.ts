/**
 * `permission` 段接线判据（A2，2026-12-11）：把 `attestkern.json` 的参数级权限规则真正接进内核审批装配。
 *
 * 事故口径：`permission` 此前只在 `FileConfig` 上声明 + 校验器登记，**内核零消费者**——
 * 用户写进配置的 `rules` 只会被读出来校验，然后丢掉；「拒绝含 npm publish 的命令」这类
 * 策略从不在运行期生效（典型「配了但从不生效」形态）。
 *
 * 本判据钉住四件事（均经 `ConfigFactory.build` 的真实装配路径，而非直接 new RuleApproval）：
 *   ① 无显式 approvals + 有 permission ⇒ RuleApproval，内置规则与用户规则合并，缺省 deny；
 *   ② 同时有 approvals 与 permission ⇒ CONFIG_ERROR（附两种修法，拒绝静默覆盖）；
 *   ③ 无 permission ⇒ 行为不变（缺省 DenyApproval）；
 *   ④ 类型面：`permission` 在 `AttestConfig` 上可直接写（不 cast 绕过类型）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { AttestConfig } from '../../src/contracts/ports/config/attestConfig.ts';
import type { ApprovalPort } from '../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../src/contracts/ports/runtime/approval/approvalRequest.ts';
import type { ResolvedConfig } from '../../src/contracts/ports/config/resolvedConfig.ts';
import { AdapterCombinationGuard } from '../../src/embed.ts';
import {
  AutoApproval,
  ConfigFactory,
  MemoryStorage,
  MockModel,
  PassthroughSandbox,
  SilentEventPort,
} from '../../src/index.ts';

/** 审批请求桩（target = 命令原文，与 ToolGate 的 RuleApproval 调用口径一致）。 */
const requestOf = (toolName: string, target: string): ApprovalRequest => ({
  sessionId: 'sess-permission',
  toolName,
  target,
});

/** 以真实装配路径构造配置（`permission` 走 AttestConfig → CorePortsAssembler → buildApprovals）。 */
const build = (overrides: Partial<AttestConfig> = {}): ResolvedConfig =>
  ConfigFactory.build({
    workspaceRoot: process.cwd(),
    maxSteps: 1,
    model: new MockModel(),
    storage: new MemoryStorage(),
    sandbox: new PassthroughSandbox(),
    events: new SilentEventPort(),
    ...overrides,
  });

test('只给 permission ⇒ RuleApproval：内置规则仍生效，未命中按缺省 deny', async () => {
  // permission 直接写在 AttestConfig 上（类型面判据：无需 cast）。
  const config = build({ permission: { rules: [{ toolName: 'shell', commandGlob: 'npm publish*', decision: 'deny' }] } });
  assert.equal(config.approvals.name, 'rules', 'permission 段必须装配成规则审批，而不是被忽略');
  // 内置基线（rm/del 拦截）仍在：用户规则是合并，不是替换。
  assert.equal(await config.approvals.decide(requestOf('shell', 'rm -rf /')), 'deny');
  // 用户参数级规则生效。
  assert.equal(await config.approvals.decide(requestOf('shell', 'npm publish --tag alpha')), 'deny');
  // 未命中任何规则的请求：defaultDecision 缺省 deny（不是 allow）。
  assert.equal(await config.approvals.decide(requestOf('write_file', 'README.md')), 'deny');
});

test('permission defaultDecision=allow × 非隔离沙箱 ⇒ 拒绝装配；显式承认风险后放行语义成立', async () => {
  const permission = {
    rules: [{ toolName: 'shell', commandGlob: 'npm publish*', decision: 'deny' as const }],
    defaultDecision: 'allow' as const,
  };
  // 2026-12-12 CR P1-1：defaultDecision=allow 的 RuleApproval 行为等价 AutoApproval，
  // 与非隔离沙箱组合必须被组合守卫拦下（此前只按端口名 'auto' 判定，'rules' 静默放过）。
  assert.throws(
    () => build({ permission }),
    (error: unknown) =>
      (error as { code?: string }).code === 'CONFIG_ERROR' &&
      /安全组合拒绝/u.test((error as Error).message),
  );
  const config = build({ permission, riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE });
  assert.equal(await config.approvals.decide(requestOf('write_file', 'README.md')), 'allow');
  assert.equal(await config.approvals.decide(requestOf('shell', 'npm publish --tag alpha')), 'deny');
  // 内置 deny 规则优先于「默认放行」：黑名单不会被 defaultDecision 洗掉。
  assert.equal(await config.approvals.decide(requestOf('shell', 'rm -rf /')), 'deny');
});

test('同时给 approvals 与 permission ⇒ CONFIG_ERROR（拒绝静默覆盖，消息给两种修法）', () => {
  assert.throws(
    () =>
      build({
        approvals: new AutoApproval(),
        permission: { rules: [{ toolName: 'shell', commandGlob: 'npm publish*', decision: 'deny' }] },
      }),
    (error: unknown) =>
      (error as { code?: string }).code === 'CONFIG_ERROR' &&
      /approvals 与 permission 同时存在/u.test((error as Error).message) &&
      /① 删除 permission 段/u.test((error as Error).message) &&
      /② 删除编程注入的 approvals/u.test((error as Error).message),
    '两种审批策略来源同时存在必须拒绝装配（否则必有一侧「配了但从不生效」）',
  );
});

test('无 permission ⇒ 行为不变：缺省 DenyApproval（fail-closed 基线）', async () => {
  const config = build();
  assert.equal(config.approvals.name, 'deny');
  assert.equal(await config.approvals.decide(requestOf('read_file', 'a.ts')), 'deny');
});

test('无 permission 且显式注入 approvals ⇒ 端口原样透传（零行为变更）', () => {
  const explicit: ApprovalPort = { name: 'explicit-spy', permitsEverything: false, decide: async () => 'deny' };
  const config = build({ approvals: explicit });
  assert.equal(config.approvals, explicit, '无 permission 时不得改写调用方注入的审批端口');
  assert.equal(config.approvals.name, 'explicit-spy');
});
