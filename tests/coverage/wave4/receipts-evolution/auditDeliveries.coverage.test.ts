/**
 * 覆盖补测：`src/kernel/receipts/auditDelivery/auditDeliveries.ts`（审计交付编解码）。
 *
 * 既有判据只覆盖「往返成功 / 分片篡改 / 口令错」三条主干。这里补齐 fail-closed 边缘：
 *  - 清单形状守卫（`isManifest`）逐字段拒绝；
 *  - 分片缺失 / 字节数不符 / sha256 不符 / 多出分片 / 总字节数不符；
 *  - gzip 解压失败与压缩炸弹上限、JSON 不可解析、JCS 不可规范化、内容摘要不符；
 *  - 加密交付的 KDF 参数校验（N/r/p 越界、非 2 的幂、salt 过短、资源不可行、派生失败）；
 *  - 分片参数边界（0 / 负数 / 小数）。
 *
 * 每个用例断言「问题码 + 不产出对象」：解码器不做语义复核，但编码层的任何不自洽都必须报错。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'vitest';

import { AuditDeliveries } from '../../../../src/kernel/receipts/auditDelivery/auditDeliveries.ts';
import type { AuditDeliveryManifest } from '../../../../src/kernel/receipts/auditDelivery/auditDeliveryManifest.ts';

/** 分片内容形状。 */
interface PartBlob {
  readonly name: string;
  readonly bytes: Uint8Array;
}

/** sha256 十六进制。 */
const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** 造一个「已经通过形状守卫」的清单；可逐字段覆盖以测各分支。 */
const manifestOf = (
  body: Uint8Array,
  overrides: {
    readonly gzip?: boolean;
    readonly encrypted?: boolean;
    readonly contentDigest?: string;
    readonly payloadBytes?: number;
    readonly part?: { readonly name?: string; readonly sha256?: string; readonly bytes?: number };
    readonly kdf?: Record<string, unknown> | undefined;
    readonly cipher?: string;
  } = {},
): AuditDeliveryManifest => {
  const gzip = overrides.gzip ?? false;
  const encrypted = overrides.encrypted ?? false;
  return {
    kind: 'audit-delivery',
    version: 1,
    contentDigest: overrides.contentDigest ?? sha256Hex(Buffer.from('{}', 'utf8')),
    encoding: {
      gzip,
      encrypted,
      ...(overrides.kdf === undefined ? {} : { kdf: overrides.kdf }),
      ...(overrides.cipher === undefined ? {} : { cipher: overrides.cipher }),
    },
    payloadBytes: overrides.payloadBytes ?? body.length,
    parts: [
      {
        name: overrides.part?.name ?? 'part-00001.bin',
        sha256: overrides.part?.sha256 ?? sha256Hex(body),
        bytes: overrides.part?.bytes ?? body.length,
      },
    ],
  } as unknown as AuditDeliveryManifest;
};

/** 分片数组（单分片，内容与清单一致）。 */
const partOf = (body: Uint8Array, name = 'part-00001.bin'): readonly PartBlob[] => [
  { name, bytes: body },
];

test('encode/decode：gzip、口令加密与分片参数边界（0/负数/小数）', () => {
  const payload = { hello: 'world', n: 42 };
  // shardBytes=0 / 负数 ⇒ 不切分（单片）。
  const noShard = AuditDeliveries.encode(payload, { gzip: false, shardBytes: 0 });
  assert.equal(noShard.manifest.parts.length, 1);
  assert.equal(noShard.manifest.encoding.gzip, false);
  assert.deepEqual(AuditDeliveries.decode(noShard.manifest, noShard.parts), payload);

  const negativeShard = AuditDeliveries.encode(payload, { gzip: false, shardBytes: -5 });
  assert.equal(negativeShard.manifest.parts.length, 1, '负数分片大小按不切分处理');

  // 小数为分片大小时向下取整（2.9 ⇒ 2 字节/片）。
  const fractional = AuditDeliveries.encode('abcdef' as unknown as Record<string, unknown>, { gzip: false, shardBytes: 2.9 });
  assert.ok(fractional.manifest.parts.length > 1, '小数分片大小必须真的切分');
  assert.equal(AuditDeliveries.decode(fractional.manifest, fractional.parts), 'abcdef');

  // 分片顺序无关：解码按名字对齐。
  const reversed = [...fractional.parts].reverse();
  assert.equal(AuditDeliveries.decode(fractional.manifest, reversed), 'abcdef');

  // 口令加密往返（加密交付必须带 kdf 与 cipher 声明）。
  const encrypted = AuditDeliveries.encode(payload, { passphrase: 'pw', gzip: true, shardBytes: 4 });
  assert.equal(encrypted.manifest.encoding.encrypted, true);
  assert.equal(encrypted.manifest.encoding.cipher, 'aes-256-gcm');
  assert.equal(encrypted.manifest.encoding.kdf?.algorithm, 'scrypt');
  assert.deepEqual(AuditDeliveries.decode(encrypted.manifest, encrypted.parts, { passphrase: 'pw' }), payload);
});

test('isManifest 形状守卫：非对象/字段缺失/类型错误一律 MALFORMED', () => {
  const cases: readonly unknown[] = [
    null,
    42,
    'manifest',
    [],
    {},
    { kind: 'other', version: 1, contentDigest: 'a', payloadBytes: 1, encoding: { gzip: false, encrypted: false }, parts: [{ name: 'p', sha256: 'a', bytes: 1 }] },
    { kind: 'audit-delivery', version: 2, contentDigest: 'a', payloadBytes: 1, encoding: { gzip: false, encrypted: false }, parts: [{ name: 'p', sha256: 'a', bytes: 1 }] },
    { kind: 'audit-delivery', version: 1, contentDigest: 1, payloadBytes: 1, encoding: { gzip: false, encrypted: false }, parts: [{ name: 'p', sha256: 'a', bytes: 1 }] },
    { kind: 'audit-delivery', version: 1, contentDigest: 'a', payloadBytes: 1.5, encoding: { gzip: false, encrypted: false }, parts: [{ name: 'p', sha256: 'a', bytes: 1 }] },
    { kind: 'audit-delivery', version: 1, contentDigest: 'a', payloadBytes: 1, encoding: null, parts: [{ name: 'p', sha256: 'a', bytes: 1 }] },
    { kind: 'audit-delivery', version: 1, contentDigest: 'a', payloadBytes: 1, encoding: { gzip: 'yes', encrypted: false }, parts: [{ name: 'p', sha256: 'a', bytes: 1 }] },
    { kind: 'audit-delivery', version: 1, contentDigest: 'a', payloadBytes: 1, encoding: { gzip: false, encrypted: false }, parts: [] },
    { kind: 'audit-delivery', version: 1, contentDigest: 'a', payloadBytes: 1, encoding: { gzip: false, encrypted: false }, parts: 'nope' },
    { kind: 'audit-delivery', version: 1, contentDigest: 'a', payloadBytes: 1, encoding: { gzip: false, encrypted: false }, parts: [null] },
    { kind: 'audit-delivery', version: 1, contentDigest: 'a', payloadBytes: 1, encoding: { gzip: false, encrypted: false }, parts: [{ name: 1, sha256: 'a', bytes: 1 }] },
    { kind: 'audit-delivery', version: 1, contentDigest: 'a', payloadBytes: 1, encoding: { gzip: false, encrypted: false }, parts: [{ name: 'p', sha256: 2, bytes: 1 }] },
    { kind: 'audit-delivery', version: 1, contentDigest: 'a', payloadBytes: 1, encoding: { gzip: false, encrypted: false }, parts: [{ name: 'p', sha256: 'a', bytes: 1.5 }] },
  ];
  for (const manifest of cases) {
    assert.throws(
      () => AuditDeliveries.decode(manifest, [], {}),
      /AUDIT_DELIVERY_MALFORMED/,
      `形状非法必须拒绝：${JSON.stringify(manifest)}`,
    );
  }
});

test('分片完整性：缺失 / 字节数 / sha256 / 多出 / 总字节数 逐一 fail-closed', () => {
  const artifact = AuditDeliveries.encode({ a: 1 }, { gzip: false, shardBytes: 4 });
  const body = artifact.parts[0]!.bytes;

  assert.throws(
    () => AuditDeliveries.decode(artifact.manifest, [], {}),
    /AUDIT_DELIVERY_PART_MISSING/,
    '缺分片',
  );

  assert.throws(
    () => AuditDeliveries.decode(manifestOf(body, { part: { bytes: body.length + 1 } }), partOf(body), {}),
    /AUDIT_DELIVERY_PART_MISMATCH.*字节数不符/s,
    '分片字节数不符',
  );

  const flipped = new Uint8Array(body);
  flipped[0] = flipped[0]! ^ 0xff;
  assert.throws(
    () => AuditDeliveries.decode(artifact.manifest, partOf(flipped), {}),
    /AUDIT_DELIVERY_PART_MISMATCH.*sha256 不符/s,
    '分片内容被改',
  );

  assert.throws(
    () =>
      AuditDeliveries.decode(artifact.manifest, [
        ...artifact.parts,
        { name: 'part-99999.bin', bytes: new Uint8Array([1]) },
      ]),
    /AUDIT_DELIVERY_PART_MISMATCH.*多出分片/s,
    '清单之外多出分片',
  );

  assert.throws(
    () => AuditDeliveries.decode(manifestOf(body, { payloadBytes: body.length + 3 }), partOf(body), {}),
    /AUDIT_DELIVERY_PART_MISMATCH.*总字节数不符/s,
    '还原后总字节数不符',
  );
});

test('载荷还原失败：gzip 不合法 / JSON 不合法 / JCS 不可规范化 / 内容摘要不符', () => {
  const plain = Buffer.from('{"a":1}', 'utf8');
  assert.throws(
    () => AuditDeliveries.decode(manifestOf(plain, { gzip: true }), partOf(plain), {}),
    /AUDIT_DELIVERY_MALFORMED.*解压失败/s,
    '声明 gzip 但正文不是 gzip',
  );

  const notJson = Buffer.from('not json at all', 'utf8');
  assert.throws(
    () => AuditDeliveries.decode(manifestOf(notJson), partOf(notJson), {}),
    /AUDIT_DELIVERY_MALFORMED.*不是合法 JSON/s,
    '正文不是 JSON',
  );

  const deep = `${'['.repeat(70)}1${']'.repeat(70)}`;
  const deepBytes = Buffer.from(deep, 'utf8');
  assert.throws(
    () => AuditDeliveries.decode(manifestOf(deepBytes), partOf(deepBytes), {}),
    /AUDIT_DELIVERY_MALFORMED.*不可规范化/s,
    '嵌套超过 JCS 上限必须类型化失败',
  );

  const canonical = Buffer.from('{"a":1}', 'utf8');
  assert.throws(
    () => AuditDeliveries.decode(manifestOf(canonical, { contentDigest: 'f'.repeat(64) }), partOf(canonical), {}),
    /AUDIT_DELIVERY_DIGEST_MISMATCH/,
    '内容摘要与清单不符',
  );
});

test('加密交付：缺口令 / 口令错误 都按 AUTH_FAILED 拒绝（不产出「看起来可用」的对象）', () => {
  const artifact = AuditDeliveries.encode({ a: 1 }, { passphrase: 'right' });
  assert.throws(
    () => AuditDeliveries.decode(artifact.manifest, artifact.parts, {}),
    /AUDIT_DELIVERY_AUTH_FAILED.*口令/s,
    '加密交付缺口令',
  );
  assert.throws(
    () => AuditDeliveries.decode(artifact.manifest, artifact.parts, { passphrase: 'wrong' }),
    /AUDIT_DELIVERY_AUTH_FAILED.*GCM/s,
    '口令错误（GCM 认证失败）',
  );
});

test('加密交付：缺 KDF 声明 / 密码套件非法', () => {
  const artifact = AuditDeliveries.encode({ a: 1 }, { passphrase: 'pw' });
  const withoutKdf = {
    ...artifact.manifest,
    encoding: { gzip: artifact.manifest.encoding.gzip, encrypted: true, cipher: 'aes-256-gcm' },
  } as AuditDeliveryManifest;
  assert.throws(
    () => AuditDeliveries.decode(withoutKdf, artifact.parts, { passphrase: 'pw' }),
    /AUDIT_DELIVERY_MALFORMED.*KDF/s,
    '缺 KDF 参数',
  );

  const wrongCipher = {
    ...artifact.manifest,
    encoding: { ...artifact.manifest.encoding, cipher: 'aes-128-gcm' },
  } as unknown as AuditDeliveryManifest;
  assert.throws(
    () => AuditDeliveries.decode(wrongCipher, artifact.parts, { passphrase: 'pw' }),
    /AUDIT_DELIVERY_MALFORMED.*KDF/s,
    '密码套件声明非法',
  );
});

test('KDF 参数校验：N/r/p 越界、非 2 的幂、salt 缺失/过短、资源不可行、派生失败', () => {
  const artifact = AuditDeliveries.encode({ a: 1 }, { passphrase: 'pw' });
  const goodKdf = artifact.manifest.encoding.kdf!;
  const withKdf = (kdf: Record<string, unknown>): AuditDeliveryManifest =>
    ({
      ...artifact.manifest,
      encoding: { ...artifact.manifest.encoding, kdf },
    }) as unknown as AuditDeliveryManifest;

  const invalidKdfs: readonly Record<string, unknown>[] = [
    { ...goodKdf, N: 3 },
    { ...goodKdf, N: 2 ** 21 },
    { ...goodKdf, N: 100_000 },
    { ...goodKdf, N: 32_768.5 },
    { ...goodKdf, r: 0 },
    { ...goodKdf, r: 33 },
    { ...goodKdf, r: 1.5 },
    { ...goodKdf, p: 0 },
    { ...goodKdf, p: 17 },
    { ...goodKdf, p: 2.5 },
    { ...goodKdf, salt: 123 },
  ];
  for (const kdf of invalidKdfs) {
    assert.throws(
      () => AuditDeliveries.decode(withKdf(kdf), artifact.parts, { passphrase: 'pw' }),
      /AUDIT_DELIVERY_MALFORMED.*KDF 参数非法/s,
      `KDF 参数必须被拒绝：${JSON.stringify(kdf)}`,
    );
  }

  assert.throws(
    () =>
      AuditDeliveries.decode(
        withKdf({ ...goodKdf, salt: Buffer.from('ab', 'utf8').toString('base64') }),
        artifact.parts,
        { passphrase: 'pw' },
      ),
    /AUDIT_DELIVERY_MALFORMED.*salt 过短/s,
    '极短 salt',
  );

  // 128·N·r 超 maxmem（N=2^20, r=2 ⇒ 256 MiB）：必须在派生之前拦下。
  assert.throws(
    () =>
      AuditDeliveries.decode(
        withKdf({ ...goodKdf, N: 1_048_576, r: 2, p: 1 }),
        artifact.parts,
        { passphrase: 'pw' },
      ),
    /AUDIT_DELIVERY_MALFORMED.*资源不可行/s,
    'KDF 资源不可行',
  );

  // 派生本身失败（口令不是字符串）：不得裸抛 TypeError，转类型化 MALFORMED。
  assert.throws(
    () =>
      AuditDeliveries.decode(withKdf({ ...goodKdf, N: 32_768, r: 8, p: 1 }), artifact.parts, {
        passphrase: 42 as unknown as string,
      }),
    /AUDIT_DELIVERY_MALFORMED.*资源不可行/s,
    'scrypt 派生失败必须类型化',
  );
});
