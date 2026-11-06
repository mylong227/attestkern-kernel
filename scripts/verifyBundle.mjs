#!/usr/bin/env node
/**
 * 离线复核审计交付物（M16 审计包 / M18 选择性披露包 / M20 交付编码）。
 *
 * 用法：
 *   node scripts/verifyBundle.mjs <bundle.json|disclosure.json|*.gz|manifest.json> [trust.json] [--passphrase=口令]
 *
 * - `bundle.json`：`AuditBundles.build()` 导出的 JSON（或 `{bundle, signature}` 已签名形态）；
 * - `disclosure.json`：`DisclosurePacks.build()` 导出的披露包（按 `kind: 'disclosure-pack'` 自动识别）；
 * - `*.gz` / gzip 魔数文件：透明解压后按上述形态复核（自 gzipping 的单文件交付）；
 * - `manifest.json`（`kind: 'audit-delivery'`，M20）：交付编码——gzip/加密/分片的交付物，
 *   分片按 manifest.parts 的 name 在清单同目录取回，`--passphrase` 供加密交付解密；
 * - `trust.json`：可选 `{ "<kid>": "<SPKI PEM>" }` 信任根。
 *
 * 退出码：0 = 所有层通过；1 = 复核失败（逐条打印问题码）；2 = 输入不可读/非法 JSON。
 * 零出网：只读本地文件，不访问签发方。
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { AuditBundles, AuditDeliveries, DisclosurePacks } from '../dist/receipts.js';

const argv = process.argv.slice(2);
const passphraseArg = argv.find((arg) => arg.startsWith('--passphrase='));
const positional = argv.filter((arg) => !arg.startsWith('--'));
const [bundlePath, trustPath] = positional;
if (bundlePath === undefined) {
  console.error(
    '用法：node scripts/verifyBundle.mjs <bundle.json|disclosure.json|*.gz|manifest.json> [trust.json] [--passphrase=口令]',
  );
  process.exit(2);
}

const readBytes = (path) => {
  try {
    return readFileSync(path);
  } catch (error) {
    console.error(`读取失败：${path}（${error instanceof Error ? error.message : String(error)}）`);
    process.exit(2);
  }
};

const readJson = (path) => {
  let bytes = readBytes(path);
  // M20：gzip 魔数（0x1f8b）透明解压——单文件 gz 交付与普通 JSON 同一条复核路径。
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    bytes = gunzipSync(bytes);
  }
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    console.error(`解析失败：${path}（${error instanceof Error ? error.message : String(error)}）`);
    process.exit(2);
  }
};

let parsed = readJson(bundlePath);
// M20：交付编码清单——按 manifest 的分片表在同目录取回分片并解码，随后走同一条复核路径。
if (typeof parsed === 'object' && parsed !== null && parsed['kind'] === 'audit-delivery') {
  const directory = dirname(bundlePath);
  const partList = Array.isArray(parsed['parts']) ? parsed['parts'] : [];
  try {
    const parts = partList.map((part) => ({
      name: String(part['name']),
      bytes: new Uint8Array(readBytes(join(directory, String(part['name'])))),
    }));
    parsed = AuditDeliveries.decode(parsed, parts, {
      ...(passphraseArg !== undefined ? { passphrase: passphraseArg.slice('--passphrase='.length) } : {}),
    });
  } catch (error) {
    console.error(`交付解码失败：${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
const trustStore = trustPath === undefined ? undefined : readJson(trustPath);
const options = trustStore === undefined ? {} : { trustStore };
// 顶层可能是签名信封（{bundle|pack, signature}）或裸包；kind 永远在包体上。
const inner =
  typeof parsed === 'object' && parsed !== null ? (parsed['pack'] ?? parsed) : parsed;
const isDisclosure =
  typeof inner === 'object' && inner !== null && inner['kind'] === 'disclosure-pack';
const verdict = isDisclosure
  ? DisclosurePacks.verify(parsed, options)
  : AuditBundles.verify(parsed, options);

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
