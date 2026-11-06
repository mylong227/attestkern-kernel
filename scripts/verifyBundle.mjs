#!/usr/bin/env node
/**
 * 离线复核审计包（M16）。
 *
 * 用法：
 *   node scripts/verifyBundle.mjs bundle.json [trust.json]
 *
 * - `bundle.json`：`buildAuditBundle()` 导出的 JSON（或 `{bundle, signature}` 已签名形态）；
 * - `trust.json`：可选 `{ "<kid>": "<SPKI PEM>" }` 信任根。
 *
 * 退出码：0 = 所有层通过；1 = 复核失败（逐条打印问题码）；2 = 输入不可读/非法 JSON。
 * 零出网：只读本地文件，不访问签发方。
 */
import { readFileSync } from 'node:fs';

import { verifyAuditBundle } from '../dist/receipts.js';

const [bundlePath, trustPath] = process.argv.slice(2);
if (bundlePath === undefined) {
  console.error('用法：node scripts/verifyBundle.mjs <bundle.json> [trust.json]');
  process.exit(2);
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    console.error(`读取失败：${path}（${error instanceof Error ? error.message : String(error)}）`);
    process.exit(2);
  }
}

const bundle = readJson(bundlePath);
const trustStore = trustPath === undefined ? undefined : readJson(trustPath);
const verdict = verifyAuditBundle(bundle, trustStore === undefined ? {} : { trustStore });

if (verdict.ok) {
  console.log(`审计包复核通过：${bundlePath}${trustStore === undefined ? '（未验签：无信任根）' : ''}`);
  process.exit(0);
}
console.error(`审计包复核失败：${bundlePath}`);
for (const problem of verdict.problems) {
  console.error(`  - [${problem.code}] ${problem.detail}`);
}
process.exit(1);
