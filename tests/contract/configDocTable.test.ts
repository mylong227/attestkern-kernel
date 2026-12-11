/** 配置表生成器契约：行尾归一、漂移定位、生成保留原 EOL。 */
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
  renderTable(rows: readonly { name: string; optional: boolean; type: string }[]): string;
  extractFields(root: string): readonly { name: string; optional: boolean; type: string }[];
  generate(root: string): { readonly content: string; readonly fieldCount: number };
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

/** 最小项目根：docs/API.md 生成区 + 真实配置面源文件；mutate 可制造漂移。 */
const fixture = async (
  eol: '\n' | '\r\n',
  mutate?: (table: string) => string,
): Promise<{ root: string; docPath: string }> => {
  const table = await load();
  const root = mkdtempSync(join(tmpdir(), 'omni-config-doc-'));
  roots.push(root);
  mkdirSync(join(root, 'docs'), { recursive: true });
  mkdirSync(join(root, 'src', 'contracts', 'ports', 'config'), { recursive: true });
  const source = readFileSync(join(REPO, 'src', 'contracts', 'ports', 'config', 'omniHarnessConfig.ts'), 'utf8');
  writeFileSync(join(root, 'src', 'contracts', 'ports', 'config', 'omniHarnessConfig.ts'), source);
  const rendered = table.renderTable(table.extractFields(root));
  const body = mutate === undefined ? rendered : mutate(rendered);
  const doc = `# API\n\n${table.BEGIN_MARK}\n${body}\n${table.END_MARK}\n`;
  const docPath = join(root, 'docs', 'API.md');
  writeFileSync(docPath, eol === '\n' ? doc : doc.split('\n').join('\r\n'));
  return { root, docPath };
};

test('CRLF 文档内容一致时判绿', async () => {
  const table = await load();
  const { root } = await fixture('\r\n');
  const verdict = table.check(root);
  assert.equal(verdict.ok, true, `CRLF 文档不应误判漂移：${verdict.reason ?? ''}`);
});

test('内容漂移必红并指名首个差异行', async () => {
  const table = await load();
  const { root } = await fixture('\n', (rendered) => rendered.replace('| `agentIdentity` | 可选 |', '| `agentIdentityXXX` | 可选 |'));
  const verdict = table.check(root);
  assert.equal(verdict.ok, false);
  assert.match(String(verdict.reason), /第 \d+ 行不一致/u);
  assert.match(String(verdict.reason), /agentIdentity/u);
});

test('生成保留文档现状行尾', async () => {
  const table = await load();
  const { root, docPath } = await fixture('\r\n', (rendered) => rendered.replace('| `agentIdentity` | 可选 |', '| `stale` | 可选 |'));
  table.generate(root);
  const written = readFileSync(docPath, 'utf8');
  assert.ok(written.includes('\r\n'), 'CRLF 文档重生成后应仍是 CRLF');
  assert.ok(!written.includes('| `stale` |'), '漂移行应被重新生成覆盖');
});
