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
  extractFields(
    root: string,
    which?: 'public' | 'resolved',
  ): readonly { name: string; optional: boolean; type: string }[];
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
