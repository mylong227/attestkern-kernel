/** 配置表生成器契约：两段覆盖、行尾归一、漂移定位、生成保留原 EOL。 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, test } from 'vitest';

import { GateScriptLoader } from '../unit/gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

interface ConfigDocTableLike {
  readonly BEGIN_MARK: string;
  readonly END_MARK: string;
  readonly SLICE_DIR: string;
  extractFields(
    root: string,
    which?: 'public' | 'resolved',
  ): readonly { name: string; optional: boolean; type: string }[];
  extractSliceRows(root: string): readonly {
    slice: string;
    owner: string;
    field: string;
    type: string;
    constraint: string;
    default: string;
    fileKeys: string;
  }[];
  generate(root: string): {
    readonly content: string;
    readonly fieldCount: number;
    readonly publicCount: number;
    readonly resolvedCount: number;
  };
  check(root: string): { readonly ok: boolean; readonly reason: string | undefined };
}

const load = async (): Promise<ConfigDocTableLike> => {
  const module = await GateScriptLoader.load<{ ConfigDocTable: ConfigDocTableLike }>(
    REPO,
    'scripts/configDocTable.ts',
  );
  return module.ConfigDocTable;
};

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** 最小项目根：docs/API.md 生成区 + 两段真实配置面源文件；mutate 可制造漂移。 */
const fixture = async (
  eol: '\n' | '\r\n',
  mutate?: (doc: string) => string,
): Promise<{ root: string; docPath: string }> => {
  const table = await load();
  const root = mkdtempSync(join(tmpdir(), 'attestkern-config-doc-'));
  roots.push(root);
  const configDir = join(root, 'src', 'contracts', 'ports', 'config');
  mkdirSync(join(root, 'docs'), { recursive: true });
  mkdirSync(configDir, { recursive: true });
  // 自包含夹具：不读仓库源码文本（tests.sourceText 预算 0），只保留生成器需要的形状。
  writeFileSync(
    join(configDir, 'attestConfig.ts'),
    [
      'export interface AttestConfig {',
      '  readonly agentIdentity?: string;',
      '  readonly evolutionRlvr?: { readonly enabled?: boolean };',
      '  readonly maxSteps?: number;',
      '}',
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(configDir, 'resolvedConfig.ts'),
    [
      "import type { AttestConfig } from './attestConfig.ts';",
      '',
      'export interface ResolvedConfig extends AttestConfig {',
      '  readonly spiller: string;',
      '  readonly tools: readonly string[];',
      '}',
      '',
    ].join('\n'),
  );
  const doc = `# API\n\n${table.BEGIN_MARK}\n${table.END_MARK}\n`;
  const docPath = join(root, 'docs', 'API.md');
  writeFileSync(docPath, eol === '\n' ? doc : doc.split('\n').join('\r\n'));
  table.generate(root);
  if (mutate !== undefined) {
    writeFileSync(docPath, mutate(readFileSync(docPath, 'utf8')));
  }
  return { root, docPath };
};

test('两段分别覆盖 AttestConfig 与 ResolvedConfig 自身声明（不混段、总数取两者之和）', async () => {
  const table = await load();
  const { root } = await fixture('\n');
  const publicRows = table.extractFields(root, 'public');
  const resolvedRows = table.extractFields(root, 'resolved');
  assert.ok(publicRows.length > 0, '用户可写段不得为空');
  assert.ok(resolvedRows.length > 0, '解析后派生段不得为空');
  assert.ok(publicRows.some((row) => row.name === 'evolutionRlvr'), '用户可写段应含 AttestConfig 字段');
  assert.ok(resolvedRows.some((row) => row.name === 'spiller'), '派生段应含 ResolvedConfig 自身字段');
  assert.equal(
    publicRows.some((row) => row.name === 'spiller'),
    false,
    '派生字段不得混进用户可写段',
  );
  const written = table.generate(root);
  assert.equal(written.publicCount, publicRows.length);
  assert.equal(written.resolvedCount, resolvedRows.length);
  assert.equal(written.fieldCount, publicRows.length + resolvedRows.length);
});

test('CRLF 文档内容一致时判绿', async () => {
  const table = await load();
  const { root } = await fixture('\r\n');
  const verdict = table.check(root);
  assert.equal(verdict.ok, true, `CRLF 文档不应误判漂移：${verdict.reason ?? ''}`);
});

test('用户可写段漂移必红并指名首个差异行', async () => {
  const table = await load();
  const { root } = await fixture('\n', (doc) =>
    doc.replace('| `agentIdentity` | 可选 |', '| `agentIdentityXXX` | 可选 |'),
  );
  const verdict = table.check(root);
  assert.equal(verdict.ok, false);
  assert.match(String(verdict.reason), /第 \d+ 行不一致/u);
  assert.match(String(verdict.reason), /agentIdentity/u);
});

test('解析后派生段漂移同样必红（--check 同时比对两段）', async () => {
  const table = await load();
  const { root } = await fixture('\n', (doc) =>
    doc.replace('| `spiller` | 必填 |', '| `spillerXXX` | 必填 |'),
  );
  const verdict = table.check(root);
  assert.equal(verdict.ok, false, '只比对用户可写段的实现会漏掉派生段漂移');
  assert.match(String(verdict.reason), /spiller/u);
});

test('生成保留文档现状行尾，并同时覆盖两段', async () => {
  const table = await load();
  const { root, docPath } = await fixture('\r\n', (doc) =>
    doc
      .replace('| `agentIdentity` | 可选 |', '| `stalePublic` | 可选 |')
      .replace('| `spiller` | 必填 |', '| `staleResolved` | 必填 |'),
  );
  const written = table.generate(root);
  const content = readFileSync(docPath, 'utf8');
  assert.ok(content.includes('\r\n'), 'CRLF 文档重生成后应仍是 CRLF');
  assert.ok(!content.includes('| `stalePublic` |'), '用户可写段漂移行应被重新生成覆盖');
  assert.ok(!content.includes('| `staleResolved` |'), '派生段漂移行应被重新生成覆盖');
  assert.equal(written.fieldCount, written.publicCount + written.resolvedCount);
});

/** 给夹具补一个最小 slice 源文件（自包含，不读仓库源码）。 */
const withSlice = async (table: ConfigDocTableLike, root: string, body: string): Promise<void> => {
  const dir = join(root, table.SLICE_DIR);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'demoSlice.ts'), body);
};

test('切片配置表从 zod schema 派生：字段/类型/约束/默认值/fileKeys 全部来自源码', async () => {
  const table = await load();
  const { root } = await fixture('\n');
  await withSlice(
    table,
    root,
    [
      "import { z } from 'zod';",
      'const schema = z.strictObject({',
      '  maxSteps: z.number().int().min(1).default(5),',
      "  mode: z.enum(['a', 'b']).default('a'),",
      '  optionalThing: z.number().positive().optional(),',
      '});',
      "export const demoSlice = new ConfigSlice('demo', 'demo-owner', schema, [], ['maxSteps', 'mode']);",
      '',
    ].join('\n'),
  );
  const rows = table.extractSliceRows(root);
  assert.equal(rows.length, 3, '三个 schema 字段都应被提取');
  const maxSteps = rows.find((row) => row.field === 'maxSteps');
  assert.ok(maxSteps !== undefined);
  assert.equal(maxSteps.slice, 'demo');
  assert.equal(maxSteps.owner, 'demo-owner');
  assert.equal(maxSteps.type, 'number');
  assert.equal(maxSteps.constraint, 'int min=1');
  assert.equal(maxSteps.default, '5');
  assert.equal(maxSteps.fileKeys, 'maxSteps, mode');
  const mode = rows.find((row) => row.field === 'mode');
  assert.ok(mode !== undefined);
  assert.equal(mode.type, 'enum');
  assert.equal(mode.default, "'a'");
  const optional = rows.find((row) => row.field === 'optionalThing');
  assert.ok(optional !== undefined);
  assert.equal(optional.constraint, 'positive', 'optional 不应作为约束泄漏到表格');
  assert.equal(optional.default, '');
});

test('配置表合并两个目录的切片，单独存在的限额定义也能触发漂移', async () => {
  const table = await load();
  const { root } = await fixture('\n');
  const dir = join(root, 'src', 'kernel', 'config', 'schema');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'runtimeLimitsSlice.ts'), [
    'const schema = z.strictObject({ http: z.number(), tools: z.number() });',
    "export const limits = new ConfigSlice('limits', 'tools', schema, [], ['limits']);",
  ].join('\n'));
  assert.equal(table.check(root).ok, false);
  await withSlice(table, root, [
    'const schema = z.strictObject({ enabled: z.boolean() });',
    "export const demo = new ConfigSlice('demo', 'demo-owner', schema, [], ['enabled']);",
  ].join('\n'));
  assert.deepEqual(table.extractSliceRows(root).map(row => [row.slice, row.field]), [
    ['demo', 'enabled'], ['limits', 'http'], ['limits', 'tools'],
  ]);
  table.generate(root);
  assert.equal(table.check(root).ok, true);
});

test('切片配置表计入生成区：新增切片后 check 必红，重生成后转绿', async () => {
  const table = await load();
  const { root, docPath } = await fixture('\n');
  assert.equal(table.check(root).ok, true, '无切片时生成区应一致');
  await withSlice(
    table,
    root,
    [
      "import { z } from 'zod';",
      'const schema = z.strictObject({ enabled: z.boolean().default(true) });',
      "export const demoSlice = new ConfigSlice('demo', 'demo-owner', schema, [], ['enabled']);",
      '',
    ].join('\n'),
  );
  const drifted = table.check(root);
  assert.equal(drifted.ok, false, '新增切片后文档未重生成，check 必红');
  assert.ok(drifted.reason !== undefined && drifted.reason.length > 0, '漂移应给出可定位原因');
  table.generate(root);
  const doc = readFileSync(docPath, 'utf8');
  assert.ok(doc.includes('`demo`'), '重生成后文档应含新切片行');
  assert.ok(doc.includes('`enabled`'));
  assert.equal(table.check(root).ok, true, '重生成后应转绿');
});
