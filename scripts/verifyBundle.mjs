#!/usr/bin/env node
/**
 * 离线复核审计交付物（M16 审计包 / M18 选择性披露包）。
 *
 * 用法：
 *   node scripts/verifyBundle.mjs <bundle.json|disclosure.json> [trust.json]
 *
 * - `bundle.json`：`buildAuditBundle()` 导出的 JSON（或 `{bundle, signature}` 已签名形态）；
 * - `disclosure.json`：`buildDisclosurePack()` 导出的披露包（按 `kind: 'disclosure-pack'` 自动识别）；
 * - `trust.json`：可选 `{ "<kid>": "<SPKI PEM>" }` 信任根。
 *
 * 退出码：0 = 所有层通过；1 = 复核失败（逐条打印问题码）；2 = 输入不可读/非法 JSON。
 * 零出网：只读本地文件，不访问签发方。
 */
import { readFileSync } from 'node:fs';

import { verifyAuditBundle, verifyDisclosurePack } from '../dist/receipts.js';

const [bundlePath, trustPath] = process.argv.slice(2);
if (bundlePath === undefined) {
  console.error('用法：node scripts/verifyBundle.mjs <bundle.json|disclosure.json> [trust.json]');
  process.exit(2);
}

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    console.error(`读取失败：${path}（${error instanceof Error ? error.message : String(error)}）`);
    process.exit(2);
  }
}

const parsed = readJson(bundlePath);
const trustStore = trustPath === undefined ? undefined : readJson(trustPath);
const options = trustStore === undefined ? {} : { trustStore };
// 顶层可能是签名信封（{bundle|pack, signature}）或裸包；kind 永远在包体上。
const inner =
  typeof parsed === 'object' && parsed !== null ? (parsed['pack'] ?? parsed) : parsed;
const isDisclosure =
  typeof inner === 'object' && inner !== null && inner['kind'] === 'disclosure-pack';
const verdict = isDisclosure
  ? verifyDisclosurePack(parsed, options)
  : verifyAuditBundle(parsed, options);

if (verdict.ok) {
  console.log(
    `${isDisclosure ? '披露包' : '审计包'}复核通过：${bundlePath}${trustStore === undefined ? '（未验签：无信任根）' : ''}`,
  );
  process.exit(0);
}
console.error(`${isDisclosure ? '披露包' : '审计包'}复核失败：${bundlePath}`);
for (const problem of verdict.problems) {
  console.error(`  - [${problem.code}] ${problem.detail}`);
}
process.exit(1);
