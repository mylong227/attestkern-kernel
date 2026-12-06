/**
 * 分域覆盖率收口（supervisor 域）：`SupervisorHealthSignal` 的三条判定面。
 *
 * 为什么直接测这个类：它只被 `core` 的工具结果管线间接调用，分域口径下
 * `src/kernel/supervisor/**` 单跑时这一整文件是 0 覆盖。本用例按「拒绝文案 → 机读码 →
 * 真实退出码」三条判据逐一钉死，覆盖 6 条拒绝模式与全部短路组合。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { SupervisorHealthSignal } from '../../../../src/kernel/supervisor/supervisorHealthSignal.ts';

test('isPolicyDenial：机读错误码优先，且只认 policy-denial / sandbox-denial', () => {
  // errorCode 存在即走机读口径，不再看文案（哪怕文案毫无拒绝特征）。
  assert.equal(SupervisorHealthSignal.isPolicyDenial('随便什么失败文案', 'policy-denial'), true);
  assert.equal(SupervisorHealthSignal.isPolicyDenial(undefined, 'sandbox-denial'), true);
  // 其它错误码一律不算策略拒绝（真实执行失败仍上报监督内核）。
  assert.equal(SupervisorHealthSignal.isPolicyDenial('监督内核(locked)：…', 'execution-error'), false);
});

test('isPolicyDenial：无错误码时回退文案模式，六条门禁拒绝格式各自命中', () => {
  const denials = [
    '监督内核(safe)：危险工具在安全模式下拒绝，零越权',
    '监督内核(locked)：危险工具在锁定模式下零越权拒绝',
    '策略拒绝（tool）：apply_patch 未获批准',
    '意图策略拒绝该动作',
    'plan mode 未批准：先提交计划',
    'plan mode 未提交：先提交计划',
    '计划端口未注入',
    'sandbox 拒绝（workspace-write）：越界路径',
    'RBAC：角色 reader 无权调用 shell',
    '[沙箱拒绝] EPERM: operation not permitted',
  ];
  for (const text of denials) {
    assert.equal(SupervisorHealthSignal.isPolicyDenial(text), true, text);
  }
});

test('isPolicyDenial：无错误码且无拒绝特征 ⇒ 真实执行失败（含空/缺省文本）', () => {
  // 文案缺失：没有证据即不算策略拒绝（fail-closed 不放过真实故障）。
  assert.equal(SupervisorHealthSignal.isPolicyDenial(undefined), false);
  assert.equal(SupervisorHealthSignal.isPolicyDenial(''), false);
  assert.equal(
    SupervisorHealthSignal.isPolicyDenial('EACCES: permission denied, open /tmp/x'),
    false,
  );
  // `[沙箱拒绝]` 只认行首前缀：中间出现不算（防文案里引用别处日志）。
  assert.equal(SupervisorHealthSignal.isPolicyDenial('日志：之前见过 [沙箱拒绝] 字样'), false);
});

test('isCommandOutcome：只认「已执行完且非零退出」的硬事实', () => {
  // 成功结果永远不是命令结果。
  assert.equal(SupervisorHealthSignal.isCommandOutcome({ ok: true, exitCode: 1 }), false);
  // 失败但没有退出码（超时/信号/进程起不来）仍是真实工具失败。
  assert.equal(SupervisorHealthSignal.isCommandOutcome({ ok: false }), false);
  // 退出码 0 说明命令成功，不是本次失败的原因。
  assert.equal(SupervisorHealthSignal.isCommandOutcome({ ok: false, exitCode: 0 }), false);
  // 非零退出码 = 命令跑完了但返回红，属命令结果而非工具健康度信号。
  assert.equal(SupervisorHealthSignal.isCommandOutcome({ ok: false, exitCode: 1 }), true);
  assert.equal(SupervisorHealthSignal.isCommandOutcome({ ok: false, exitCode: 127 }), true);
});
