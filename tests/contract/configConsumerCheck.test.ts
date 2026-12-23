/** 配置键 consumer 机检契约：孤儿字段红灯、消费证据绿灯、定义文件不算消费、白名单需理由。 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, test } from 'vitest';

import { GateScriptLoader } from '../unit/gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

interface ConsumerCheckLike {
  readonly SLICE_DIR: string;
  readonly WAIVERS: Readonly<Record<string, string>>;
  collectSliceFields(root: string): readonly {
    slice: string;
    field: string;
    defineFile: string;
  }[];
  check(root: string): {
    readonly ok: boolean;
    readonly orphanFields: readonly string[];
    readonly waivedFields: readonly string[];
    readonly checkedFields: number;
  };
}

const load = async (): Promise<ConsumerCheckLike> => {
  const module = await GateScriptLoader.load<{ ConfigConsumerCheck: ConsumerCheckLike }>(
    REPO,
    'scripts/configConsumerCheck.ts',
  );
  return module.ConfigConsumerCheck;
};

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * 最小自包含夹具：一个 slice 定义文件 + 可选的一个消费文件。
 * @param opts 字段与是否提供消费点。
 * @returns 仓库根。
 */
const fixture = (opts: {
  readonly field: string;
  readonly directory?: 'slices' | 'schema';
  readonly withConsumer: boolean;
  readonly consumerIsDefinition?: boolean;
}): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-consumer-'));
  roots.push(root);
  const sliceDir = join(root, 'src', 'kernel', 'config', opts.directory ?? 'slices');
  mkdirSync(sliceDir, { recursive: true });
  writeFileSync(
    join(sliceDir, 'demoSlice.ts'),
    [
      'import { z } from "zod";',
      'import { ConfigSlice } from "./configSlice.ts";',
      `const schema = z.strictObject({ ${opts.field}: z.boolean().default(true) });`,
      `export const demoSlice = new ConfigSlice("demo", "demo-owner", schema, [], ["${opts.field}"]);`,
      '',
    ].join('\n'),
  );
  if (opts.withConsumer) {
    const target = opts.consumerIsDefinition
      ? join(sliceDir, 'demoConfig.ts')
      : join(root, 'src', 'kernel', 'bootstrap', 'demoAssembler.ts');
    mkdirSync(join(target, '..'), { recursive: true });
    // 消费者文件简单读一次字段属性。
    writeFileSync(
      target,
      `export const read = (cfg: Record<string, unknown>): unknown => cfg.${opts.field};\n`,
    );
  }
  return root;
};

test('真实仓库：collectSliceFields 从真实 schema 提取到全部已迁字段', async () => {
  const check = await load();
  // 只读 slices 和 schema 目录（快）；全量 consumer 判定由 CLI 门禁 config:consumer:check 在 verify:surface 承担，
  // 避免测试内重复全仓 AST 扫描与 coverage 阶段并发争用 CPU。
  const sites = check.collectSliceFields(REPO);
  const fields = new Set(sites.map((s) => s.field));
  assert.ok(fields.size >= 18, `已迁字段数应 ≥18，实际 ${String(fields.size)}`);
  assert.ok(fields.has('retryEnabled'), '应含 modelAccess schema 字段');
  assert.ok(fields.has('modelRetryMaxAttempts'), '应含 modelAccess fileKey');
  assert.ok(fields.has('costBudgetSoftRatio'), '应含 costBudget schema 字段');
});

test('孤儿字段（定义文件外无读取点）判红并点名字段', async () => {
  const check = await load();
  const root = fixture({ field: 'orphanFlag', withConsumer: false });
  const result = check.check(root);
  assert.equal(result.ok, false);
  assert.ok(result.orphanFields.some((f) => f.includes('orphanFlag')));
});

test('定义文件内的读取不算消费证据（防止自证清白）', async () => {
  const check = await load();
  const root = fixture({ field: 'selfOnly', withConsumer: true, consumerIsDefinition: true });
  const result = check.check(root);
  assert.equal(result.ok, false);
  assert.ok(result.orphanFields.some((f) => f.includes('selfOnly')));
});

test('装配层的真实读取算消费证据，门禁转绿', async () => {
  const check = await load();
  const root = fixture({ field: 'wiredFlag', withConsumer: true });
  const result = check.check(root);
  assert.equal(result.ok, true);
  assert.deepEqual(result.orphanFields, []);
});

test('collectSliceFields 同时提取 schema 字段与 fileKeys', async () => {
  const check = await load();
  const root = fixture({ field: 'dualField', withConsumer: false });
  const sites = check.collectSliceFields(root);
  assert.equal(sites.length, 1);
  assert.equal(sites[0]?.slice, 'demo');
  assert.equal(sites[0]?.field, 'dualField');
});

test('完整配置清单拒绝遗漏、重复、无实际读取、失效测试和错误映射', async () => {
  const { ConfigOwnershipCheck } = await GateScriptLoader.load<{
    ConfigOwnershipCheck: new (root: string) => { check(document: string): string[] };
  }>(REPO, 'scripts/configOwnershipCheck.ts');
  const check = new ConfigOwnershipCheck(REPO);
  const document = readFileSync(join(REPO, 'docs/CONFIG_OWNERSHIP.md'), 'utf8');
  assert.deepEqual(check.check(document), []);
  const field = document.split(/\r?\n/u).find(line => line.startsWith('| `workspaceRoot`'))!;
  const bad = [
    [document.replace(field, ''), '用户 缺少 workspaceRoot'],
    [document.replace(field, field + '\n' + field), '用户 重复或未知 workspaceRoot'],
    [document.replace(field, field.replace('启动 A', '')), 'workspaceRoot 缺归属'],
    [document.replace(field, field.replace('memoryStackAssembler.ts', 'configKeyAliases.ts')), 'workspaceRoot 无对应读取'],
    [document.replace(field, field.replace('.test.ts', '.removed.test.ts')), 'workspaceRoot 缺测试'],
    [document.replace('`model_adapter`、', ''), '别名 缺少 model_adapter'],
    [document.replace('defaults/ssrf.json)', 'defaults/other.json)'), '默认文件 缺少 defaults/ssrf.json'],
    [document.replace('`ATTESTKERN_MAX_STEPS` | `maxSteps`', '`ATTESTKERN_MAX_STEPS` | `model`'), '环境映射 缺少'],
  ] as const;
  for (const [changed, reason] of bad) {
    assert.ok(check.check(changed).some(issue => issue.includes(reason)), reason);
  }
});

test('共享 schema 同样检查真实消费，定义文件的读取不能充当消费点', async () => {
  const check = await load();
  const root = fixture({ directory: 'schema', field: 'sharedFlag', withConsumer: true, consumerIsDefinition: true });
  assert.deepEqual(check.check(root).orphanFields, ['demo.sharedFlag']);
  const used = fixture({ directory: 'schema', field: 'sharedFlag', withConsumer: true });
  assert.equal(check.check(used).ok, true);
});
