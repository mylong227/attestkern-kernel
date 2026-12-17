#!/usr/bin/env node
/**
 * 离线复核审计交付物（M16 审计包 / M18 选择性披露包 / M20 交付编码）。
 *
 * 用法：
 *   node scripts/verifyBundle.ts <bundle.json|evidence.json|disclosure.json|*.gz|manifest.json> [trust.json] [--passphrase=口令] [--require-evidence]
 *
 * - `bundle.json`：`AuditBundles.build()` 导出的 JSON（或 `{bundle, signature}` 已签名形态）；
 * - `evidence.json`：独立的 in-toto/DSSE 证据信封（须配 `--evidence-verifier`）；
 * - `disclosure.json`：`DisclosurePacks.build()` 导出的披露包（按 `kind: 'disclosure-pack'` 自动识别）；
 * - `*.gz` / gzip 魔数文件：透明解压后按上述形态复核（自 gzipping 的单文件交付）；
 * - `manifest.json`（`kind: 'audit-delivery'`，M20）：交付编码——gzip/加密/分片的交付物，
 *   分片按 manifest.parts 的 name 在清单同目录取回，`--passphrase` 供加密交付解密；
 * - `trust.json`：可选 `{ "<kid>": "<SPKI PEM>" }` 信任根；
 * - `--evidence-verifier=<module.mjs>`：可选受信本地模块，默认导出的
 *   `{ policy?, verifySignature, verifyAnchor }` 提供证据签名与外部锚复核。
 *
 * 退出码：0 = 所有层通过；1 = 复核失败（逐条打印问题码）；2 = 输入不可读/非法 JSON。
 * 零出网：只读本地文件，不访问签发方。
 */
import { readFileSync, statSync } from 'node:fs';
import { basename, dirname, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

import { AuditBundles, AuditDeliveries, DisclosurePacks, EvidenceVerifier } from '../dist/receipts.js';
import type {
  AuditBundle,
  DisclosurePack,
  EvidenceAnchor,
  EvidencePolicy,
  SignedAuditBundle,
  SignedDisclosurePack,
} from '../dist/receipts.js';

/** 输入文件/解压结果的字节上限（2026-11-10 安全审计：不可信第三方包 + 压缩炸弹）。 */
const MAX_INPUT_BYTES = 64 * 1024 * 1024;
const MAX_INFLATED_BYTES = 64 * 1024 * 1024;

const argv = process.argv.slice(2);
const passphraseArg = argv.find((arg) => arg.startsWith('--passphrase='));
const evidenceVerifierArg = argv.find((arg) => arg.startsWith('--evidence-verifier='));
const signatureOnly = argv.includes('--signature-only');
const requireEvidence = signatureOnly || argv.includes('--require-evidence');
const positional = argv.filter((arg) => !arg.startsWith('--'));
const [bundlePath, trustPath] = positional;
if (bundlePath === undefined) {
  console.error(
    '用法：node scripts/verifyBundle.ts <bundle.json|evidence.json|disclosure.json|*.gz|manifest.json> [trust.json] ' +
      '[--passphrase=口令] [--evidence-verifier=<module.mjs>] [--require-evidence] [--signature-only]',
  );
  process.exit(2);
}

const readBytes = (path: string): Buffer => {
  try {
    const size = statSync(path).size;
    if (size > MAX_INPUT_BYTES) {
      console.error(`输入过大：${path}（${String(size)} > ${String(MAX_INPUT_BYTES)} 字节）`);
      process.exit(2);
    }
    return readFileSync(path);
  } catch (error) {
    console.error(`读取失败：${path}（${error instanceof Error ? error.message : String(error)}）`);
    process.exit(2);
  }
};

/**
 * 分片路径：只接受**纯文件名**且解析后仍在校验目录内。
 * @param directory 清单所在目录。
 * @param rawName manifest 里的分片名（不可信）。
 * @returns 安全绝对路径。
 */
const partPath = (directory: string, rawName: unknown): string => {
  const name = String(rawName);
  const base = resolve(directory);
  const target = resolve(base, name);
  if (
    name === '' ||
    basename(name) !== name ||
    !/^[A-Za-z0-9._-]+$/u.test(name) ||
    target === base ||
    !target.startsWith(base + sep)
  ) {
    console.error(`分片名非法（拒绝路径穿越）：${name}`);
    process.exit(2);
  }
  return target;
};

const readJson = <T>(path: string): T => {
  let bytes = readBytes(path);
  // M20：gzip 魔数（0x1f8b）透明解压——单文件 gz 交付与普通 JSON 同一条复核路径。
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      bytes = gunzipSync(bytes, { maxOutputLength: MAX_INFLATED_BYTES });
    } catch (error) {
      console.error(`解压失败或超过上限：${path}（${error instanceof Error ? error.message : String(error)}）`);
      process.exit(2);
    }
  }
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    console.error(`解析失败：${path}（${error instanceof Error ? error.message : String(error)}）`);
    process.exit(2);
  }
};

/** JSON 对象守卫（非对象/数组不当作字段容器；不可信输入不抛）。 */
const isJsonObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

interface EvidenceVerifierModule {
  readonly policy?: EvidencePolicy | undefined;
  readonly verifySignature: (
    signerId: string,
    bytes: Uint8Array,
    signature: Uint8Array,
  ) => boolean;
  readonly verifyAnchor: (anchor: EvidenceAnchor, payloadHash: string) => boolean;
}

/** 加载审阅方显式指定的本地证据适配器；模块路径由调用方控制，绝不来自待验包。 */
const loadEvidenceVerifier = async (arg: string | undefined): Promise<EvidenceVerifierModule | undefined> => {
  if (arg === undefined) return undefined;
  const spec = arg.slice('--evidence-verifier='.length).trim();
  if (spec === '') {
    console.error('证据验证器参数非法：--evidence-verifier= 后必须给出本地模块路径');
    process.exit(2);
  }
  try {
    const loaded: unknown = await import(pathToFileURL(resolve(spec)).href);
    const candidate = isJsonObject(loaded) && 'default' in loaded ? loaded['default'] : loaded;
    if (!isJsonObject(candidate) || typeof candidate['verifySignature'] !== 'function' ||
        typeof candidate['verifyAnchor'] !== 'function') {
      console.error(`证据验证器模块形状非法：${spec}（需导出 verifySignature 与 verifyAnchor）`);
      process.exit(2);
    }
    const policy = candidate['policy'];
    return {
      ...(policy !== undefined ? { policy: policy as EvidencePolicy } : {}),
      verifySignature: candidate['verifySignature'] as EvidenceVerifierModule['verifySignature'],
      verifyAnchor: candidate['verifyAnchor'] as EvidenceVerifierModule['verifyAnchor'],
    };
  } catch (error) {
    console.error(`加载证据验证器失败：${spec}（${error instanceof Error ? error.message : String(error)}）`);
    process.exit(2);
  }
};

let parsed: unknown = readJson<unknown>(bundlePath);
// M20：交付编码清单——按 manifest 的分片表在同目录取回分片并解码，随后走同一条复核路径。
if (isJsonObject(parsed) && parsed['kind'] === 'audit-delivery') {
  const directory = dirname(bundlePath);
  const rawParts = parsed['parts'];
  const partList: readonly unknown[] = Array.isArray(rawParts) ? rawParts : [];
  try {
    const parts = partList.map((part) => {
      const rawName = isJsonObject(part) ? part['name'] : undefined;
      return {
        name: String(rawName),
        bytes: new Uint8Array(readBytes(partPath(directory, rawName))),
      };
    });
    parsed = AuditDeliveries.decode(parsed, parts, {
      ...(passphraseArg !== undefined ? { passphrase: passphraseArg.slice('--passphrase='.length) } : {}),
    });
  } catch (error) {
    console.error(`交付解码失败：${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

const rawTrustStore: unknown = trustPath === undefined ? undefined : readJson<unknown>(trustPath);
if (rawTrustStore !== undefined && (!isJsonObject(rawTrustStore) ||
    Object.values(rawTrustStore).some((value) => typeof value !== 'string'))) {
  console.error(`信任根文件形状非法：${trustPath}（须为 { "<kid>": "<SPKI PEM>" }）`);
  process.exit(2);
}
const trustStore = rawTrustStore as Readonly<Record<string, string>> | undefined;
const evidenceVerifier = await loadEvidenceVerifier(evidenceVerifierArg);
if (signatureOnly && (!trustStore || evidenceVerifier)) {
  console.error('--signature-only 只适用于附带信任文件且未指定外部验证器的审计包');
  process.exit(2);
}
const options = {
  ...(trustStore === undefined ? {} : { trustStore, evidenceTrustStore: trustStore }),
  ...(requireEvidence ? { requireEvidence: true } : {}),
  ...(signatureOnly ? { evidencePolicy: { requireAnchor: false, trustedSigners: [] } } : {}),
  ...(evidenceVerifier === undefined ? {} : {
    ...(evidenceVerifier.policy === undefined ? {} : { evidencePolicy: evidenceVerifier.policy }),
    verifyEvidence: evidenceVerifier.verifySignature,
    verifyEvidenceAnchor: evidenceVerifier.verifyAnchor,
  }),
};
const isEvidenceEnvelope = (value: unknown): boolean =>
  isJsonObject(value) && typeof value['payload'] === 'string' &&
  typeof value['payloadHash'] === 'string' && typeof value['signature'] === 'string' &&
  typeof value['signerId'] === 'string';
if (isEvidenceEnvelope(parsed)) {
  if (evidenceVerifier === undefined) {
    console.error(`证据信封复核失败：${bundlePath}`);
    console.error('  - [EVIDENCE_VERIFIER_MISSING] 未提供 --evidence-verifier=<module.mjs>');
    process.exit(1);
  }
  const verdict = EvidenceVerifier.verify(
    parsed,
    evidenceVerifier.verifySignature,
    evidenceVerifier.policy ?? { requireAnchor: true, trustedSigners: [] },
    evidenceVerifier.verifyAnchor,
  );
  if (verdict.valid) {
    console.log(`证据信封复核通过：${bundlePath}`);
    process.exit(0);
  }
  console.error(`证据信封复核失败：${bundlePath}`);
  for (const reason of verdict.reasons) console.error(`  - [${reason}]`);
  process.exit(1);
}
// 顶层可能是签名信封（{bundle|pack, signature}）或裸包；kind 永远在包体上。
const inner = isJsonObject(parsed) ? (parsed['pack'] ?? parsed) : parsed;
/** 包体 kind 判定（非对象 = false；不可信输入不抛）。 */
const isDisclosurePack = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'disclosure-pack';
const isDisclosure = isDisclosurePack(inner);
if (isDisclosure && requireEvidence) {
  console.error('[EVIDENCE_MISSING] 披露包不支持强制证据复核，请提供含证据的审计包');
  process.exit(1);
}
const verdict = isDisclosure
  ? DisclosurePacks.verify(parsed as DisclosurePack | SignedDisclosurePack, options)
  : AuditBundles.verify(parsed as AuditBundle | SignedAuditBundle, options);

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
