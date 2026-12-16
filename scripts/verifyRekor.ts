#!/usr/bin/env node
/**
 * 真实 Rekor 只读条目离线复核（P0-A 验收判据第 2 条，CR 2026-12）。
 *
 * 用法：
 *   node scripts/verifyRekor.ts --selfcheck
 *     # 用固定真实条目 fixture（rekor.sigstore.dev logIndex=100000）+ 日志公钥自检，零出网。
 *   node scripts/verifyRekor.ts <entry.json> <publickey.pem>
 *     # 复核调用方自行取回的单条 Rekor v1 条目：
 *     #   entry.json 为 `{"<uuid>": {body, integratedTime, logID, logIndex, verification}}`
 *     #   publickey.pem 为日志 SPKI PEM（必须由可信来源注入，本脚本不内置信任根）。
 *
 * 退出码：0 = 四层复核通过；1 = 复核失败（打印机读问题码）；2 = 输入不可读/形状非法。
 * 零出网：本脚本只读本地文件；网络取回条目属调用方职责。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RekorOfflineVerifier } from '../src/kernel/receipts/rekor/rekorOfflineVerifier.ts';
import type { RekorEntry } from '../src/contracts/ports/receipts/rekor/rekorEntry.ts';

/** 打印结论并返回退出码。 */
const conclude = (verdict: ReturnType<typeof RekorOfflineVerifier.verify>): number => {
  if (verdict.valid) {
    console.log(`[rekor] OK leaf=${verdict.leafHash} root=${verdict.recoveredRoot} treeSize=${String(verdict.treeSize)}`);
    return 0;
  }
  console.error(`[rekor] FAIL code=${verdict.code} reason=${verdict.reason}`);
  return 1;
};

const argv = process.argv.slice(2);
if (argv[0] === '--selfcheck') {
  const fixtureDir = fileURLToPath(new URL('../tests/fixtures/', import.meta.url));
  const raw = JSON.parse(readFileSync(`${fixtureDir}rekor-v1-entry.json`, 'utf8')) as Record<string, RekorEntry>;
  const uuid = Object.keys(raw)[0];
  const key = readFileSync(`${fixtureDir}rekor-v1-publickey.pem`, 'utf8');
  if (uuid === undefined) {
    console.error('[rekor] FAIL 自检 fixture 无条目');
    process.exit(2);
  }
  process.exit(conclude(RekorOfflineVerifier.verify(uuid, raw[uuid]!, key)));
}

const [entryPath, keyPath] = argv as [string | undefined, string | undefined];
if (entryPath === undefined || keyPath === undefined) {
  console.error('用法：node scripts/verifyRekor.ts --selfcheck | <entry.json> <publickey.pem>');
  process.exit(2);
}
try {
  const raw = JSON.parse(readFileSync(entryPath, 'utf8')) as Record<string, RekorEntry>;
  const uuid = Object.keys(raw)[0];
  if (uuid === undefined) {
    console.error('[rekor] FAIL 条目文件无 uuid key');
    process.exit(2);
  }
  const key = readFileSync(keyPath, 'utf8');
  process.exit(conclude(RekorOfflineVerifier.verify(uuid, raw[uuid]!, key)));
} catch (err) {
  console.error(`[rekor] FAIL 输入不可读：${err instanceof Error ? err.message : String(err)}`);
  process.exit(2);
}
