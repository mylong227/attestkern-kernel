import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { ErrorMessage } from "../../../foundation/errorMessage.ts";
import type { AuditDeliveryArtifact } from "../auditDelivery/auditDeliveryArtifact.ts";
import type { AuditDeliveryDecodeOptions } from "../auditDelivery/auditDeliveryDecodeOptions.ts";
import type { AuditDeliveryManifest } from "../auditDelivery/auditDeliveryManifest.ts";
import type { AuditDeliveryOptions } from "../auditDelivery/auditDeliveryOptions.ts";
import type { AuditDeliveryPart } from "../auditDelivery/auditDeliveryPart.ts";
import type { AuditDeliveryPayload } from "../auditDelivery/auditDeliveryPayload.ts";
import { Jcs } from "../../../foundation/jcs.ts";
import { AUTH_TAG_BYTES, IV_BYTES, KDF_MAXMEM, KDF_N, KDF_P, KDF_R, KEY_BYTES, PART_PAD, SALT_BYTES } from "./auditDeliveryValues.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

export class AuditDeliveries {
  /** 解压后正文上限（字节）：压缩炸弹防护（2026-11-10 安全审计）。 */
  public static readonly MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024;

  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 编码交付物。
   * @param input 已签名审计包 / 披露包 / 裸包（含签名字段则一并编码，复核方仍可验签）。
   * @param options 压缩 / 加密 / 分片选项。
   * @returns manifest + 分片内容。
   */
  public static encode(
    input: Record<string, unknown>,
    options: AuditDeliveryOptions = {},
  ): AuditDeliveryArtifact {
    const canonical = Buffer.from(Jcs.serialize(input), 'utf8');
    const gzipped = options.gzip !== false;
    const payload = gzipped ? gzipSync(canonical) : canonical;
    const encrypted = options.passphrase !== undefined;
    const body = encrypted
      ? AuditDeliveries.encrypt(payload, options.passphrase as string)
      : { bytes: payload, kdf: undefined, cipher: undefined };
    const shardBytes =
      options.shardBytes !== undefined && options.shardBytes > 0
        ? Math.floor(options.shardBytes)
        : body.bytes.length;
    const parts: AuditDeliveryPart[] = [];
    const partBlobs: { name: string; bytes: Uint8Array }[] = [];
    for (let offset = 0; offset < body.bytes.length; offset += shardBytes) {
      const slice = body.bytes.subarray(offset, Math.min(offset + shardBytes, body.bytes.length));
      const name = `part-${String(parts.length + 1).padStart(PART_PAD, '0')}.bin`;
      parts.push({
        name,
        sha256: createHash('sha256').update(slice).digest('hex'),
        bytes: slice.length,
      });
      partBlobs.push({ name, bytes: new Uint8Array(slice) });
    }
    return {
      manifest: {
        kind: 'audit-delivery',
        version: 1,
        contentDigest: createHash('sha256').update(canonical).digest('hex'),
        encoding: {
          gzip: gzipped,
          encrypted,
          ...(body.kdf !== undefined ? { kdf: body.kdf } : {}),
          ...(body.cipher !== undefined ? { cipher: body.cipher } : {}),
        },
        payloadBytes: body.bytes.length,
        parts,
      },
      parts: partBlobs,
    };
  }

  /**
   * 解码交付物（传输完整性校验 + 还原；不做语义复核）。
   * @param manifest 交付清单（JSON.parse 结果）。
   * @param parts 分片内容（与 manifest.parts 同名同序；顺序无关，按名对齐）。
   * @param options 口令（加密交付物必填）。
   * @returns 编码前的对象（已签名信封或裸包）——直接交给 `AuditBundles.verify` 等。
   * @throws Error 形状非法 / 分片摘要或字节数不符 / 内容摘要不符 / 口令缺失或错误。
   */
  public static decode(
    manifest: unknown,
    parts: readonly { readonly name: string; readonly bytes: Uint8Array }[],
    options: AuditDeliveryDecodeOptions = {},
  ): AuditDeliveryPayload {
    if (!AuditDeliveries.isManifest(manifest)) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 'AUDIT_DELIVERY_MALFORMED: ' + `交付清单形状非法（kind/version/contentDigest/parts）`);
    }
    const byName = new Map(parts.map((part) => [part.name, part.bytes]));
    const chunks: Buffer[] = [];
    for (const expected of manifest.parts) {
      const actual = byName.get(expected.name);
      if (actual === undefined) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'AUDIT_DELIVERY_PART_MISSING: ' + `缺少分片 ${String(expected.name)}`);
      }
      if (actual.length !== expected.bytes) {
        throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
          'AUDIT_DELIVERY_PART_MISMATCH: ' + `分片 ${String(expected.name)} 字节数不符` +
            `（期望 ${String(expected.bytes)}，实际 ${String(actual.length)}）`,
        );
      }
      const digest = createHash('sha256').update(actual).digest('hex');
      if (digest !== expected.sha256) {
        throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
          'AUDIT_DELIVERY_PART_MISMATCH: ' + `分片 ${String(expected.name)} sha256 不符（传输中被改或截断）`,
        );
      }
      chunks.push(Buffer.from(actual));
      byName.delete(expected.name);
    }
    if (byName.size > 0) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
        'AUDIT_DELIVERY_PART_MISMATCH: ' + `manifest 之外多出分片 ${String([...byName.keys()].join(', '))}`,
      );
    }
    // TS 5.7 收窄：concat/decipher/gunzip 的产物泛型不同，统一放宽到 ArrayBufferLike 视图。
    let body: Buffer<ArrayBufferLike> = Buffer.concat(chunks);
    if (body.length !== manifest.payloadBytes) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
        'AUDIT_DELIVERY_PART_MISMATCH: ' + `还原后总字节数不符` +
          `（期望 ${String(manifest.payloadBytes)}，实际 ${String(body.length)}）`,
      );
    }
    if (manifest.encoding.encrypted) {
      body = AuditDeliveries.decrypt(manifest, body, options.passphrase);
    }
    if (manifest.encoding.gzip) {
      // 解压上限（2026-11-10 安全审计）：`payloadBytes` 只是**压缩后**大小，1 KB 的 gzip
      // 可膨胀到 GB 级（压缩炸弹）。超限转 MALFORMED，绝不把整份膨胀结果读进内存。
      try {
        body = gunzipSync(body, { maxOutputLength: AuditDeliveries.MAX_DECOMPRESSED_BYTES });
      } catch (error) {
        throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
          'AUDIT_DELIVERY_MALFORMED: ' + `解压失败或超过解压上限（${String(ErrorMessage.of(error))}）`,
        );
      }
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.toString('utf8')) as unknown;
    } catch (error) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
        'AUDIT_DELIVERY_MALFORMED: ' + `还原内容不是合法 JSON（${String(ErrorMessage.of(error))}）`,
      );
    }
    let canonicalBytes: Buffer;
    try {
      canonicalBytes = Buffer.from(Jcs.serialize(parsed), 'utf8');
    } catch (error) {
      // 深嵌套等 JCS 不可规范化的载荷：类型化失败（不可裸抛 JcsError 穿透类型面）。
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
        'AUDIT_DELIVERY_MALFORMED: ' + `还原内容不可规范化为 JCS 字节（${String(ErrorMessage.of(error))}）`,
      );
    }
    const digest = createHash('sha256').update(canonicalBytes).digest('hex');
    if (digest !== manifest.contentDigest) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
        'AUDIT_DELIVERY_DIGEST_MISMATCH: ' + `还原对象的内容摘要与清单不符——交付物在编码层之外被改写`,
      );
    }
    return parsed as AuditDeliveryPayload;
  }

  /** 口令派生 + AES-256-GCM 认证加密。 */
  private static encrypt(
    payload: Buffer,
    passphrase: string,
  ): {
    bytes: Buffer;
    kdf: AuditDeliveryManifest['encoding']['kdf'];
    cipher: 'aes-256-gcm';
  } {
    const salt = randomBytes(SALT_BYTES);
    const iv = randomBytes(IV_BYTES);
    const key = scryptSync(passphrase, salt, KEY_BYTES, {
      N: KDF_N,
      r: KDF_R,
      p: KDF_P,
      maxmem: KDF_MAXMEM,
    });
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      bytes: Buffer.concat([iv, tag, ciphertext]),
      kdf: {
        algorithm: 'scrypt',
        salt: salt.toString('base64'),
        N: KDF_N,
        r: KDF_R,
        p: KDF_P,
      },
      cipher: 'aes-256-gcm',
    };
  }

  /** 认证解密（口令错误 / 密文被改 → GCM 认证失败，fail-closed）。 */
  private static decrypt(
    manifest: AuditDeliveryManifest,
    body: Buffer,
    passphrase: string | undefined,
  ): Buffer {
    const kdf = manifest.encoding.kdf;
    if (passphrase === undefined) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 'AUDIT_DELIVERY_AUTH_FAILED: ' + `交付物已加密，需要提供口令（--passphrase）`);
    }
    if (kdf === undefined || manifest.encoding.cipher !== 'aes-256-gcm') {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 'AUDIT_DELIVERY_MALFORMED: ' + `加密交付缺少 KDF 参数或密码套件声明`);
    }
    // 2026-11-07 审计 P2：KDF 参数来自外部 manifest，未校验会让 scrypt 收到字符串/巨大 N
    // （TypeError 或内存 DoS）或极短盐。全部按交互级合理区间 fail-closed 校验。
    if (
      !Number.isInteger(kdf.N) ||
      kdf.N < 16_384 ||
      kdf.N > 1_048_576 ||
      (kdf.N & (kdf.N - 1)) !== 0 ||
      !Number.isInteger(kdf.r) ||
      kdf.r < 1 ||
      kdf.r > 32 ||
      !Number.isInteger(kdf.p) ||
      kdf.p < 1 ||
      kdf.p > 16 ||
      typeof kdf.salt !== 'string'
    ) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 'AUDIT_DELIVERY_MALFORMED: ' + `KDF 参数非法（N/r/p 越界或 salt 缺失）`);
    }
    const salt = Buffer.from(kdf.salt, 'base64');
    if (salt.length < 8) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 'AUDIT_DELIVERY_MALFORMED: ' + `KDF salt 过短（至少 8 字节）`);
    }
    const iv = body.subarray(0, IV_BYTES);
    const tag = body.subarray(IV_BYTES, IV_BYTES + AUTH_TAG_BYTES);
    const ciphertext = body.subarray(IV_BYTES + AUTH_TAG_BYTES);
    // 2026-11-11 审计 P3：区间校验只保证 N/r/p 各自合法，128·N·r 仍可超 maxmem
    // （如 N=2^20, r=8 ⇒ 1 GiB > 64 MiB）⇒ 原生 RangeError 裸抛。先做资源预检，
    // scrypt 本体也收进 try，任何派生失败都归类型化 MALFORMED（未认证输入不例外）。
    if (128 * kdf.N * kdf.r > KDF_MAXMEM) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 'AUDIT_DELIVERY_MALFORMED: ' + `KDF 参数资源不可行（128·N·r 超过 maxmem 预算或派生失败）`);
    }
    let key: Buffer;
    try {
      key = scryptSync(passphrase, salt, KEY_BYTES, {
        N: kdf.N,
        r: kdf.r,
        p: kdf.p,
        maxmem: KDF_MAXMEM,
      });
    } catch {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 'AUDIT_DELIVERY_MALFORMED: ' + `KDF 参数资源不可行（128·N·r 超过 maxmem 预算或派生失败）`);
    }
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 'AUDIT_DELIVERY_AUTH_FAILED: ' + `口令错误或密文被改（GCM 认证失败）`);
    }
  }

  /** 形状守卫（fail-closed：复核器同款纪律，外部 JSON 不裸解引用）。 */
  private static isManifest(value: unknown): value is AuditDeliveryManifest {
    if (typeof value !== 'object' || value === null) return false;
    const record = value as Record<string, unknown>;
    const encoding = record['encoding'];
    if (record['kind'] !== 'audit-delivery' || record['version'] !== 1) return false;
    if (typeof record['contentDigest'] !== 'string') return false;
    if (typeof record['payloadBytes'] !== 'number' || !Number.isInteger(record['payloadBytes'])) {
      return false;
    }
    if (typeof encoding !== 'object' || encoding === null) return false;
    const flags = encoding as Record<string, unknown>;
    if (typeof flags['gzip'] !== 'boolean' || typeof flags['encrypted'] !== 'boolean') return false;
    const partList = record['parts'];
    if (!Array.isArray(partList) || partList.length === 0) return false;
    return partList.every((part: unknown) => {
      if (typeof part !== 'object' || part === null) return false;
      const item = part as Record<string, unknown>;
      return (
        typeof item['name'] === 'string' &&
        typeof item['sha256'] === 'string' &&
        typeof item['bytes'] === 'number' &&
        Number.isInteger(item['bytes'])
      );
    });
  }
}
