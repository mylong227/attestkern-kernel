/**
 * 通用文案目录（`defaults/kernel-texts.json`）与反硬编码终局判据（2026-11-09 全量外置）。
 *
 * 两类断言：
 *  1. 目录可加载、键值非空、缺键 fail-closed；
 *  2. 全仓 `src/**` 扫描无中文文案残留（配置自举报错走 `defaults/bootstrap-texts.json`，
 *     浏览器 bundle 的投影标签由宿主注入；无目录级豁免）。
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { KernelTexts } from '../../src/kernel/util/kernelTexts.ts';
import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

interface ScanRow {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

test('kernel-texts：目录非空、键值非空且缺键 fail-closed', () => {
  const data = KernelTexts.load();
  const keys = Object.keys(data);
  assert.ok(keys.length > 2_000, `通用文案条目过少：${String(keys.length)}`);
  for (const [key, value] of Object.entries(data)) {
    assert.equal(typeof value, 'string', `${key} 不是字符串`);
    assert.notEqual(value.trim(), '', `${key} 是空串`);
  }
  assert.throws(() => KernelTexts.get('not-a-real-key'));
});

test('反硬编码：src 全目录不存在未外置的中文文案', async () => {
  const scan = await GateScriptLoader.load<{
    TextLiteralScan: { scan(root: string): { rows: ScanRow[]; scanned: number } };
  }>(REPO, 'scripts/lib/textLiteralScan.mjs');
  const result = scan.TextLiteralScan.scan(REPO);
  assert.ok(result.scanned > 1_000, `扫描文件过少：${String(result.scanned)}`);
  const offenders = result.rows
    .map((row) => `${row.file}:${String(row.line)}  ${row.text.replace(/\n/gu, '\\n')}`)
    .slice(0, 20);
  assert.deepEqual(
    result.rows,
    [],
    `以下位置仍有未外置的中文文案（应迁入 defaults/kernel-texts.json）：\n${offenders.join('\n')}`,
  );
});
