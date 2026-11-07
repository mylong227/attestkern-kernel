/**
 * 契约测试只经公开入口（2026-11-07 审计 P1-47 的机检）。
 *
 * `tests/contract/` 的价值在于「像外部消费者一样使用公开面」：一旦深路径导入
 * `src/kernel/**` 或 `src/contracts/ports/**` 的内部实现，测试就与内部结构耦合，
 * 重构时既拦不住真实回归、又会制造假失败。本判据扫描契约测试的 import，只允许
 * 公开入口模块（`src/index.ts`、文档化的子路径入口）。
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

const CONTRACT_DIR = fileURLToPath(new URL('../contract', import.meta.url));

/** 公开入口模块（出现这些前缀之外的 src 深路径即违规）。 */
const PUBLIC_ENTRIES: readonly string[] = [
  '../../src/index.ts',
  '../../src/mcp.ts',
  '../../src/embed.ts',
  '../../src/receipts.ts',
  '../../src/sandbox.ts',
  '../../src/governance.ts',
  '../../src/workbench.ts',
  '../../src/tools.ts',
  '../../src/workbench-view.ts',
  '../../src/protocols/',
];

test('契约测试只从公开入口导入（深路径导入立即变红）', () => {
  const violations: string[] = [];
  for (const file of readdirSync(CONTRACT_DIR).filter((name) => name.endsWith('.test.ts'))) {
    const source = readFileSync(join(CONTRACT_DIR, file), 'utf8');
    const imports = source.matchAll(/from\s+'([^']+)'/gu);
    for (const match of imports) {
      const specifier = match[1] ?? '';
      if (!specifier.startsWith('../../src/')) continue;
      if (PUBLIC_ENTRIES.some((entry) => specifier.startsWith(entry))) continue;
      violations.push(`${file}: ${specifier}`);
    }
  }
  assert.deepEqual(violations, [], `契约测试不得深路径导入内部实现：\n${violations.join('\n')}`);
});
