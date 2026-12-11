/**
 * attestkern-200c · capability 域缺口收口：契约校验的分支与评估器上下文合并。
 *
 * 只补「真实可达但此前无用例」的分支；结构性不可达已按裁决删除（见 wasmSkillSchema 的
 * `Buffer.from(...,'base64')` 死 catch——该 API 对非法字符是**宽松忽略**，永不抛错）。
 */
import { test } from 'vitest';
import assert from 'node:assert/strict';

import { WorkflowTemplateSchema } from '../../../../src/kernel/capability/schemas/workflowTemplateSchema.ts';
import {
  WasmSkillSchema,
  MAX_WASM_SKILL_MODULE_BYTES,
} from '../../../../src/kernel/capability/schemas/wasmSkillSchema.ts';
import { CapabilityEvaluator } from '../../../../src/kernel/capability/capabilityEvaluator.ts';
import { CapabilitySchemaRegistry } from '../../../../src/kernel/capability/capabilitySchemaRegistry.ts';
import { SkillSchema } from '../../../../src/kernel/capability/schemas/skillSchema.ts';
import type { CapabilityRecord } from '../../../../src/contracts/ports/capability.ts';

/** 造一条最小资产记录。 */
const recordOf = (asset: unknown, schemaKind: string): CapabilityRecord => {
  return {
    asset,
    schemaKind,
    lineage: { parents: [], operator: 'attestkern-200c', bornAt: '2026-12-06T00:00:00.000Z' },
    fitness: undefined,
    governance: {
      trustTier: 'core',
      isolation: 'in-process',
      state: 'active',
      ledgerSeq: undefined,
    },
  };
};

/** 合法模板的最小形态。 */
const template = {
  name: 't',
  description: 'd',
  inputs: ['seed'],
  steps: [
    { name: 's1', action: 'a1', requires: ['seed'], produces: ['mid'] },
    { name: 's2', action: 'a2', requires: ['mid'], produces: ['out'] },
  ],
};

test('模板校验：inputs 缺失/非数组/含非字符串 ⇒ 拒绝', () => {
  const schema = new WorkflowTemplateSchema();
  assert.deepStrictEqual(schema.validate({ ...template, inputs: undefined }), {
    ok: false,
    reason: '模板 inputs 必须是字符串数组（可为空数组）',
  });
  assert.strictEqual(schema.validate({ ...template, inputs: 'seed' }).ok, false);
  assert.strictEqual(schema.validate({ ...template, inputs: ['seed', 7] }).ok, false);
});

test('模板校验：单步非对象 ⇒ 拒绝（validateStep 结构面第一道）', () => {
  const schema = new WorkflowTemplateSchema();
  assert.deepStrictEqual(schema.validate({ ...template, steps: [null] }), {
    ok: false,
    reason: '模板每一步必须是对象',
  });
  assert.strictEqual(schema.validate({ ...template, steps: [7] }).ok, false);
});

test('模板校验：单步 name/action 缺失或空白 ⇒ 拒绝', () => {
  const schema = new WorkflowTemplateSchema();
  const missingName = { ...template, steps: [{ action: 'a', requires: [], produces: [] }] };
  assert.deepStrictEqual(schema.validate(missingName), {
    ok: false,
    reason: '模板步骤字段 name 缺失或为空',
  });
  const blankAction = { ...template, steps: [{ name: 's', action: '   ', requires: [], produces: [] }] };
  assert.deepStrictEqual(schema.validate(blankAction), {
    ok: false,
    reason: '模板步骤字段 action 缺失或为空',
  });
});

test('模板校验：requires/produces 非字符串数组 ⇒ 拒绝；合法模板满足率恒 1', () => {
  const schema = new WorkflowTemplateSchema();
  const badRequires = {
    ...template,
    steps: [{ name: 's', action: 'a', requires: 'seed', produces: [] }],
  };
  assert.deepStrictEqual(schema.validate(badRequires), {
    ok: false,
    reason: '模板步骤字段 requires 必须是字符串数组',
  });
  const badProduces = {
    ...template,
    steps: [{ name: 's', action: 'a', requires: [], produces: [1] }],
  };
  assert.strictEqual(schema.validate(badProduces).ok, false);
  assert.deepStrictEqual(schema.validate(template), { ok: true });
  assert.strictEqual(WorkflowTemplateSchema.satisfactionOf(template), 1);
});

test('wasm 校验：base64 字符数超上限 ⇒ 解码前即拒绝（不做同尺寸分配）', () => {
  const schema = new WasmSkillSchema();
  const maxEncodedChars = Math.ceil((MAX_WASM_SKILL_MODULE_BYTES * 4) / 3) + 4;
  const verdict = schema.validate({
    name: 'w',
    description: 'd',
    moduleBase64: 'A'.repeat(maxEncodedChars + 1),
  });
  assert.strictEqual(verdict.ok, false);
  assert.strictEqual(verdict.ok ? '' : verdict.reason.startsWith('模块字节超限'), true);
});

test('wasm 校验：编码长度合规但解码后字节超上限 ⇒ 拒绝（双闸门都在）', () => {
  const schema = new WasmSkillSchema();
  // 22,369,624 个 base64 字符解码为 16,777,218 字节：大于 16 MiB，但字符数仍在闸门之内。
  const oversized = Buffer.alloc(MAX_WASM_SKILL_MODULE_BYTES + 2);
  oversized[0] = 0x00;
  oversized[1] = 0x61;
  oversized[2] = 0x73;
  oversized[3] = 0x6d;
  const encoded = oversized.toString('base64');
  const verdict = schema.validate({ name: 'w', description: 'd', moduleBase64: encoded });
  assert.strictEqual(verdict.ok, false);
  assert.strictEqual(verdict.ok ? '' : verdict.reason.includes('模块字节超限'), true);
});

test('评估器：context 有无 bucketKey 两条合并路径都成立', async () => {
  const schemas = new CapabilitySchemaRegistry();
  schemas.register(new SkillSchema());
  const skill = { name: 's1', description: 'd', instructions: 'i' };

  const withoutContext = new CapabilityEvaluator({ schemas });
  assert.strictEqual((await withoutContext.evaluate(recordOf(skill, 'skill'))).verifiable, true);

  const withContext = new CapabilityEvaluator({
    schemas,
    evaluator: 'attestkern-200c',
    context: { evaluator: 'attestkern-200c', bucketKey: 'bucket-a' },
  });
  const verdict = await withContext.evaluate(recordOf(skill, 'skill'));
  assert.strictEqual(verdict.verifiable, true);
  assert.strictEqual(verdict.reason, 'verified:skill');
});
