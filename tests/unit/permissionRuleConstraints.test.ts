/**
 * permission 规则约束校验（2026-11-08 审计 P2）。
 *
 * 缺陷形态：`RuleApproval.matches` 对未声明的条件一律返回 `true`，于是
 * `{ "decision": "allow" }` 通过校验后变成 **allow-all**——用户以为写了限制，实际放开了全部；
 * 反之 `{ "toolName": "shel" }`（拼错）同样通过校验却永不命中，是「配了但从不生效」。
 * 判据：写入路径要求每条规则至少声明一个约束；声明的约束仍按既有类型规则校验。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { PermissionConfigValidator } from '../../src/kernel/config/permissionConfigValidator.ts';
import type { FileConfig } from '../../src/kernel/config/configFile.ts';

const validator = new PermissionConfigValidator();

const validate = (rules: readonly unknown[]): string | undefined =>
  validator.validate({ permission: { rules } } as unknown as FileConfig);

test('无约束规则（等于 allow-all）必须被拒绝', () => {
  const error = validate([{ decision: 'allow' }]);
  assert.ok(error !== undefined);
  assert.match(error, /至少需要一个约束/u);
});

test('拼错 toolName 属于「有约束但永不命中」：校验放行，运行期语义由使用方自查', () => {
  // toolName 是合法约束 ⇒ 校验通过；但运行期永不命中的风险由注释与工具名清单约束。
  assert.equal(validate([{ toolName: 'shel', decision: 'allow' }]), undefined);
});

test('声明任一约束即合法（toolName / commandPrefix / commandGlob）', () => {
  assert.equal(validate([{ toolName: 'shell', decision: 'deny' }]), undefined);
  assert.equal(validate([{ commandPrefix: 'rm ', decision: 'deny' }]), undefined);
  assert.equal(validate([{ commandGlob: 'git **', decision: 'ask' }]), undefined);
});

test('decision 仍必填；未知字段仍拒绝（既有语义不变）', () => {
  assert.match(String(validate([{ toolName: 'shell' }])), /缺 decision/u);
  assert.match(
    String(validate([{ toolName: 'shell', decision: 'allow', extra: 1 }])),
    /未知配置项/u,
  );
});
