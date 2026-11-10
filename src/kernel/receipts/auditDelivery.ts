/**
 * 审计交付编码（M20）：把审计包/披露包变成**可运输的字节**——gzip 压缩、口令加密
 * （scrypt + AES-256-GCM）、分片（manifest + 独立摘要分片）。
 *
 * ## 分层口径
 *
 * - **编码不复核**：`decode` 只还原字节并校验传输完整性（分片摘要 / 内容摘要 / GCM 认证），
 *   语义复核仍交给 `AuditBundles.verify` / `DisclosurePacks.verify`——与「签名不验语义」同一条线。
 * - **摘要口径不变**：对外锚定继续用 `AuditBundles.digest(bundle)`（包体 JCS 摘要）；
 *   manifest 的 `contentDigest` 是「交付对象本身的 JCS 摘要」（对已签名信封即含签名的整体），
 *   用于传输级完整性——两个口径各自成立，文档分开写。
 * - **诚实边界**：加密保护的是**机密性**（交付物经不可信信道/落盘场景）；完整性与来源
 *   仍由包签名 + 信任根承担；口令强度是宿主责任。scrypt 参数（N/r/p）随 manifest 如实
 *   记录，复核方零出网可解。
 *
 * @maturity L1 — roundtrip / 分片篡改 / 口令错误 / 压缩收益 / CLI 由契约判据钉死
 * @maturityEvidence tests/contract/auditDelivery.test.ts
 */
import { ErrorMessage } from '../util/errorMessage.ts';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
} from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

import { Jcs } from './jcs.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 编码选项（交付物生成）。 */
export interface AuditDeliveryOptions {
  /** gzip 压缩（缺省开）：JSON 事件流典型压缩比 ~90%。 */
  readonly gzip?: boolean;
  /** 口令（提供即加密）：scrypt 派生密钥 + AES-256-GCM 认证加密。 */
  readonly passphrase?: string;
  /** 分片字节上限（提供即分片）：每片独立 sha256，单片损坏可定位、可并行传输。 */
  readonly shardBytes?: number;
}

/** 单个分片描述（manifest 内）。 */
export interface AuditDeliveryPart {
  /** 分片文件名（固定模式 `part-00001.bin`…）。 */
  readonly name: string;
  /** 分片内容 sha256（hex）。 */
  readonly sha256: string;
  /** 分片字节数。 */
  readonly bytes: number;
}

/** 交付清单（`manifest.json`）。 */
export interface AuditDeliveryManifest {
  readonly kind: 'audit-delivery';
  readonly version: 1;
  /** 交付对象（decode 的返回值）的 JCS sha256（hex）——传输级完整性锚。 */
  readonly contentDigest: string;
  readonly encoding: {
    readonly gzip: boolean;
    readonly encrypted: boolean;
    /** 加密时的 KDF 参数（复核方据此零出网解密）。 */
    readonly kdf?: {
      readonly algorithm: 'scrypt';
      readonly salt: string;
      readonly N: number;
      readonly r: number;
      readonly p: number;
    };
    readonly cipher?: 'aes-256-gcm';
  };
  /** 编码后（分片前）的总字节数。 */
  readonly payloadBytes: number;
  readonly parts: readonly AuditDeliveryPart[];
}

/** 编码产物：manifest + 分片内容（调用方落盘 / 传输）。 */
export interface AuditDeliveryArtifact {
  readonly manifest: AuditDeliveryManifest;
  readonly parts: readonly { readonly name: string; readonly bytes: Uint8Array }[];
}

/** 解码选项。 */
export interface AuditDeliveryDecodeOptions {
  /** 口令（加密交付物必填；与 encode 选项一致）。 */
  readonly passphrase?: string;
}

/** GCM 认证标签字节长度（Node 取 16）。 */
const AUTH_TAG_BYTES = 16;
/** GCM 推荐 IV 长度。 */
const IV_BYTES = 12;
/** 盐字节长度。 */
const SALT_BYTES = 16;
/** scrypt 交互级参数（OWASP 2024 推荐档）。 */
const KDF_N = 32_768;
const KDF_R = 8;
const KDF_P = 1;
/** scrypt 内存预算：128·N·r 恰为 32 MiB，Node 缺省 maxmem 同值会因内部开销溢出，放宽到 64 MiB。 */
const KDF_MAXMEM = 64 * 1024 * 1024;
/** 派生密钥字节长度（AES-256）。 */
const KEY_BYTES = 32;
/** 分片文件名位数。 */
const PART_PAD = 5;

/** 交付对象形态：已签名信封或裸包（decode 原样还原，交给上层 verify）。 */
export type AuditDeliveryPayload = Record<string, unknown>;

/**
 * 审计交付编码领域类（M20）：`encode` 产出可运输字节，`decode` 还原为可复核对象。
 * 全静态、零实例状态——编码是无参数化外的纯变换（随机量在盐/IV 内部生成）。
 */
export class AuditDeliveries {
  /** 解压后正文上限（字节）：压缩炸弹防护（2026-11-10 安全审计）。 */
  public static readonly MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024;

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
      throw new Error('AUDIT_DELIVERY_MALFORMED: ' + KernelTexts.get('auditDelivery.decode.error.1'));
    }
    const byName = new Map(parts.map((part) => [part.name, part.bytes]));
    const chunks: Buffer[] = [];
    for (const expected of manifest.parts) {
      const actual = byName.get(expected.name);
      if (actual === undefined) {
        throw new Error('AUDIT_DELIVERY_PART_MISSING: ' + KernelTexts.get('auditDelivery.decode.error.2', { arg0: String(expected.name) }));
      }
      if (actual.length !== expected.bytes) {
        throw new Error(
          'AUDIT_DELIVERY_PART_MISMATCH: ' + KernelTexts.get('auditDelivery.decode.error.3', { arg0: String(expected.name) }) +
            KernelTexts.get('auditDelivery.decode.error.4', { arg0: String(expected.bytes), arg1: String(actual.length) }),
        );
      }
      const digest = createHash('sha256').update(actual).digest('hex');
      if (digest !== expected.sha256) {
        throw new Error(
          'AUDIT_DELIVERY_PART_MISMATCH: ' + KernelTexts.get('auditDelivery.decode.error.5', { arg0: String(expected.name) }),
        );
      }
      chunks.push(Buffer.from(actual));
      byName.delete(expected.name);
    }
    if (byName.size > 0) {
      throw new Error(
        'AUDIT_DELIVERY_PART_MISMATCH: ' + KernelTexts.get('auditDelivery.decode.error.6', { arg0: String([...byName.keys()].join(', ')) }),
      );
    }
    // TS 5.7 收窄：concat/decipher/gunzip 的产物泛型不同，统一放宽到 ArrayBufferLike 视图。
    let body: Buffer<ArrayBufferLike> = Buffer.concat(chunks);
    if (body.length !== manifest.payloadBytes) {
      throw new Error(
        'AUDIT_DELIVERY_PART_MISMATCH: ' + KernelTexts.get('auditDelivery.decode.error.7') +
          KernelTexts.get('auditDelivery.decode.error.8', { arg0: String(manifest.payloadBytes), arg1: String(body.length) }),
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
        throw new Error(
          'AUDIT_DELIVERY_MALFORMED: ' + KernelTexts.get('auditDelivery.decode.error.11', { arg0: String(ErrorMessage.of(error)) }),
        );
      }
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.toString('utf8')) as unknown;
    } catch (error) {
      throw new Error(
        'AUDIT_DELIVERY_MALFORMED: ' + KernelTexts.get('auditDelivery.decode.error.9', { arg0: String(ErrorMessage.of(error)) }),
      );
    }
    let canonicalBytes: Buffer;
    try {
      canonicalBytes = Buffer.from(Jcs.serialize(parsed), 'utf8');
    } catch (error) {
      // 深嵌套等 JCS 不可规范化的载荷：类型化失败（不可裸抛 JcsError 穿透类型面）。
      throw new Error(
        'AUDIT_DELIVERY_MALFORMED: ' + KernelTexts.get('auditDelivery.decode.error.12', { arg0: String(ErrorMessage.of(error)) }),
      );
    }
    const digest = createHash('sha256').update(canonicalBytes).digest('hex');
    if (digest !== manifest.contentDigest) {
      throw new Error(
        'AUDIT_DELIVERY_DIGEST_MISMATCH: ' + KernelTexts.get('auditDelivery.decode.error.10'),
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
      throw new Error('AUDIT_DELIVERY_AUTH_FAILED: ' + KernelTexts.get('auditDelivery.decrypt.error.1'));
    }
    if (kdf === undefined || manifest.encoding.cipher !== 'aes-256-gcm') {
      throw new Error('AUDIT_DELIVERY_MALFORMED: ' + KernelTexts.get('auditDelivery.decrypt.error.2'));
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
      throw new Error('AUDIT_DELIVERY_MALFORMED: ' + KernelTexts.get('auditDelivery.decrypt.error.3'));
    }
    const salt = Buffer.from(kdf.salt, 'base64');
    if (salt.length < 8) {
      throw new Error('AUDIT_DELIVERY_MALFORMED: ' + KernelTexts.get('auditDelivery.decrypt.error.4'));
    }
    const iv = body.subarray(0, IV_BYTES);
    const tag = body.subarray(IV_BYTES, IV_BYTES + AUTH_TAG_BYTES);
    const ciphertext = body.subarray(IV_BYTES + AUTH_TAG_BYTES);
    // 2026-11-11 审计 P3：区间校验只保证 N/r/p 各自合法，128·N·r 仍可超 maxmem
    // （如 N=2^20, r=8 ⇒ 1 GiB > 64 MiB）⇒ 原生 RangeError 裸抛。先做资源预检，
    // scrypt 本体也收进 try，任何派生失败都归类型化 MALFORMED（未认证输入不例外）。
    if (128 * kdf.N * kdf.r > KDF_MAXMEM) {
      throw new Error('AUDIT_DELIVERY_MALFORMED: ' + KernelTexts.get('auditDelivery.decrypt.error.6'));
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
      throw new Error('AUDIT_DELIVERY_MALFORMED: ' + KernelTexts.get('auditDelivery.decrypt.error.6'));
    }
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new Error('AUDIT_DELIVERY_AUTH_FAILED: ' + KernelTexts.get('auditDelivery.decrypt.error.5'));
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
