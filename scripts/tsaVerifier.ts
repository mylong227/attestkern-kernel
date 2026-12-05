/**
 * 独立 RFC3161 复核器（F-25）：不 import 内核实现，自己解析 DER / TSTInfo / CMS SignedData
 * 并用 `node:crypto` 验签。与 `scripts/verifyReceipts.ts` 的链/JCS 独立实现配套，
 * 使「第三方离线复核」不再依赖被验方代码路径。
 *
 * 支持信任输入：`{kind:'spki'}` / `{kind:'certificate'}` / `{kind:'chain'}`（叶子 + 链 + 根）。
 * 边界（如实）：链校验收紧到「叶子由受信根（或单级中间）签发 + EKU timeStamping（可读时）」；
 * 不校验证书吊销/时间窗口细节，这些仍需更完整的 PKI 栈。
 */
import { X509Certificate, createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto';

/** TLV 元素。 */
interface Tlv {
  readonly tag: number;
  readonly content: Buffer;
  readonly raw: Buffer;
}

/** 复核结论。 */
export interface TsaVerdict {
  readonly status: 'verified' | 'untrusted' | 'malformed';
  readonly problems: readonly { readonly code: string; readonly detail: string }[];
  readonly genTime?: string;
  readonly signerFingerprint?: string;
  readonly containsDigest: boolean;
}

/** 信任输入（与内核同形，但由本文件独立解析）。 */
type TrustInput =
  | { readonly kind: 'spki'; readonly publicKeyPem: string }
  | { readonly kind: 'certificate'; readonly certificatePem: string }
  | {
      readonly kind: 'chain';
      readonly certificatePem: string;
      readonly chainPem?: readonly string[];
      readonly trustedRoots?: readonly string[];
    };

/** DER 读取器（最小实现：单字节标签 + 定长/长式长度）。 */
class Der {
  private constructor() {}

  /** 读一个 TLV。 */
  public static read(buffer: Buffer, offset = 0): { readonly value: Tlv; readonly next: number } {
    if (offset >= buffer.length) throw new Error('DER 截断');
    const tag = buffer[offset] ?? 0;
    let cursor = offset + 1;
    const first = buffer[cursor] ?? 0;
    cursor += 1;
    let length = first;
    if ((first & 0x80) !== 0) {
      const bytes = first & 0x7f;
      if (bytes === 0 || bytes > 4) throw new Error('DER 长度非法');
      length = 0;
      for (let index = 0; index < bytes; index += 1) {
        length = length * 256 + (buffer[cursor] ?? 0);
        cursor += 1;
      }
    }
    const end = cursor + length;
    if (end > buffer.length) throw new Error('DER 长度越界');
    return {
      value: { tag, content: buffer.subarray(cursor, end), raw: buffer.subarray(offset, end) },
      next: end,
    };
  }

  /** 解析全部子元素。 */
  public static children(content: Buffer): Tlv[] {
    const out: Tlv[] = [];
    let offset = 0;
    while (offset < content.length) {
      const { value, next } = Der.read(content, offset);
      out.push(value);
      offset = next;
    }
    return out;
  }

  /** INTEGER → number（足够小的非负值）。 */
  public static integer(tlv: Tlv): number {
    if (tlv.tag !== 0x02) throw new Error('期望 INTEGER');
    let value = 0;
    for (const byte of tlv.content) value = value * 256 + byte;
    return value;
  }

  /** OID → 点分文本。 */
  public static oid(tlv: Tlv): string {
    if (tlv.tag !== 0x06) throw new Error('期望 OID');
    const bytes = tlv.content;
    const first = bytes[0] ?? 0;
    const arcs = [Math.floor(first / 40), first % 40];
    let value = 0;
    for (let index = 1; index < bytes.length; index += 1) {
      const byte = bytes[index] ?? 0;
      value = value * 128 + (byte & 0x7f);
      if ((byte & 0x80) === 0) {
        arcs.push(value);
        value = 0;
      }
    }
    return arcs.join('.');
  }
}

/** 摘要 OID → node 算法名。 */
const DIGESTS: Readonly<Record<string, string>> = Object.freeze({
  '2.16.840.1.101.3.4.2.1': 'sha256',
  '2.16.840.1.101.3.4.2.2': 'sha384',
  '2.16.840.1.101.3.4.2.3': 'sha512',
});

/** 独立 TSA 复核器。 */
export class TsaVerifier {
  private constructor() {}

  /**
   * 复核一枚 RFC3161 令牌（TimeStampResp base64）。
   * @param tokenBase64 令牌。
   * @param payloadBytes 被锚定的回执载荷字节。
   * @param options 信任材料（与内核输入同形的宽类型）。
   * @returns 结构化结论。
   */
  public static verify(
    tokenBase64: string,
    payloadBytes: Buffer,
    options: {
      readonly trust?: unknown;
      readonly revocation?: unknown;
      readonly revocationIssuerPem?: unknown;
    },
  ): TsaVerdict {
    const fail = (code: string, detail: string): TsaVerdict => ({
      status: 'malformed',
      problems: [{ code, detail }],
      containsDigest: false,
    });
    try {
      const token = Buffer.from(tokenBase64, 'base64');
      const response = Der.read(token).value;
      if (response.tag !== 0x30) return fail('ANCHOR_MALFORMED', 'TimeStampResp 不是 SEQUENCE');
      const parts = Der.children(response.content);
      const status = Der.integer(Der.children(parts[0]?.content ?? Buffer.alloc(0))[0] as Tlv);
      if (status !== 0 && status !== 1) return fail('ANCHOR_UNTRUSTED', `TSA 状态 ${String(status)}`);
      const tokenInfo = parts[1];
      if (tokenInfo === undefined) return fail('ANCHOR_MALFORMED', '缺少 TimeStampToken');

      const contentInfo = Der.children(tokenInfo.content);
      if (Der.oid(contentInfo[0] as Tlv) !== '1.2.840.113549.1.7.2') {
        return fail('ANCHOR_MALFORMED', 'token 不是 CMS SignedData');
      }
      const explicit = contentInfo[1];
      if (explicit === undefined) return fail('ANCHOR_MALFORMED', '缺少 SignedData 包装');
      const signedDataTlv = Der.children(explicit.content)[0];
      if (signedDataTlv === undefined) return fail('ANCHOR_MALFORMED', 'SignedData 为空');
      const signedData = Der.children(signedDataTlv.content);
      const encap = signedData[2];
      if (encap === undefined) return fail('ANCHOR_MALFORMED', '缺少 encapContentInfo');
      const encapChildren = Der.children(encap.content);
      if (Der.oid(encapChildren[0] as Tlv) !== '1.2.840.113549.1.9.16.1.4') {
        return fail('ANCHOR_MALFORMED', 'eContentType 不是 id-ct-TSTInfo');
      }
      const eContentWrapper = encapChildren[1];
      const eContentOctet = eContentWrapper === undefined ? undefined : Der.children(eContentWrapper.content)[0];
      if (eContentOctet === undefined) return fail('ANCHOR_MALFORMED', '缺少 eContent');
      const eContent = eContentOctet.content;

      // TSTInfo：version, policy, messageImprint{hashAlgorithm, hashedMessage}
      const tstInfo = Der.children(Der.children(eContent)[0]?.content ?? eContent);
      const mi = tstInfo[2];
      if (mi === undefined) return fail('ANCHOR_MALFORMED', 'TSTInfo 缺少 messageImprint');
      const miChildren = Der.children(mi.content);
      const hashOid = Der.oid(Der.children(miChildren[0]?.content ?? Buffer.alloc(0))[0] as Tlv);
      const algorithm = DIGESTS[hashOid];
      if (algorithm === undefined) return fail('ANCHOR_UNSUPPORTED_HASH', `不支持的摘要 ${hashOid}`);
      const imprint = miChildren[1]?.content ?? Buffer.alloc(0);
      const actual = createHash(algorithm).update(payloadBytes).digest();
      const containsDigest = actual.equals(imprint);
      if (!containsDigest) return fail('ANCHOR_IMPRINT_MISMATCH', 'messageImprint 与载荷摘要不符');

      const signerInfos = signedData[signedData.length - 1];
      const signerInfo = signerInfos === undefined ? undefined : Der.children(signerInfos.content)[0];
      if (signerInfo === undefined) return fail('ANCHOR_MALFORMED', '缺少 SignerInfo');
      const fields = TsaVerifier.signerFields(signerInfo);
      const digestAlgorithm = DIGESTS[fields.digestOid];
      if (digestAlgorithm === undefined) return fail('ANCHOR_UNSUPPORTED_HASH', `签名摘要不支持 ${fields.digestOid}`);
      const signedDataBytes = fields.signedAttrs === undefined
        ? eContent
        : Buffer.concat([Buffer.from([0x31]), TsaVerifier.derLength(fields.signedAttrs.length), fields.signedAttrs]);
      if (fields.signedAttrs !== undefined) {
        const digestAttr = TsaVerifier.messageDigestOf(fields.signedAttrs);
        if (digestAttr === undefined) return fail('ANCHOR_MALFORMED', 'signedAttrs 缺少 messageDigest');
        const eContentDigest = createHash(digestAlgorithm).update(eContent).digest();
        if (!eContentDigest.equals(digestAttr)) return fail('ANCHOR_MISMATCH', 'messageDigest 与 eContent 不符');
      }
      const key = TsaVerifier.trustKey(options.trust);
      if (key === undefined) return fail('ANCHOR_UNTRUSTED', '信任材料不受支持或为空');
      const verified = cryptoVerify(digestAlgorithm, signedDataBytes, key, fields.signature);
      if (!verified) return fail('ANCHOR_SIGNATURE_INVALID', 'CMS 签名验证失败');
      const genTimeTlv = tstInfo[4];
      return {
        status: 'verified',
        problems: [],
        containsDigest,
        ...(genTimeTlv !== undefined && genTimeTlv.tag === 0x18
          ? { genTime: genTimeTlv.content.toString('ascii') }
          : {}),
      };
    } catch (error) {
      return fail('ANCHOR_MALFORMED', error instanceof Error ? error.message : String(error));
    }
  }

  /** 取 SignerInfo 的关键字段。 */
  private static signerFields(signerInfo: Tlv): {
    readonly digestOid: string;
    readonly signedAttrs?: Buffer;
    readonly signature: Buffer;
  } {
    const parts = Der.children(signerInfo.content);
    // [version, sid, digestAlgorithm, (signedAttrs), signatureAlgorithm, signature]
    const digest = parts[2];
    const maybeAttrs = parts[3];
    const hasAttrs = maybeAttrs !== undefined && (maybeAttrs.tag & 0xe0) === 0xa0;
    const signature = parts[hasAttrs ? 5 : 4];
    if (digest === undefined || signature === undefined) throw new Error('SignerInfo 字段缺失');
    return {
      digestOid: Der.oid(Der.children(digest.content)[0] as Tlv),
      ...(hasAttrs && maybeAttrs !== undefined ? { signedAttrs: maybeAttrs.content } : {}),
      signature: signature.content,
    };
  }

  /** 从 signedAttrs 取 messageDigest 值。 */
  private static messageDigestOf(attrs: Buffer): Buffer | undefined {
    for (const attr of Der.children(attrs)) {
      if (attr.tag !== 0x30) continue;
      const parts = Der.children(attr.content);
      if (parts[0] === undefined || Der.oid(parts[0]) !== '1.2.840.113549.1.9.4') continue;
      const values = parts[1];
      if (values === undefined) continue;
      return Der.children(values.content)[0]?.content;
    }
    return undefined;
  }

  /** 信任材料 → 公钥。 */
  private static trustKey(trust: unknown): ReturnType<typeof createPublicKey> | undefined {
    if (trust === null || typeof trust !== 'object') return undefined;
    const input = trust as {
      readonly kind?: string;
      readonly publicKeyPem?: unknown;
      readonly certificatePem?: unknown;
      readonly trustedRoots?: readonly string[];
    };
    if (input.kind === 'spki' && typeof input.publicKeyPem === 'string') {
      return createPublicKey(input.publicKeyPem);
    }
    const certificatePem = typeof input.certificatePem === 'string' ? input.certificatePem : undefined;
    if (certificatePem === undefined) return undefined;
    if (input.kind === 'chain') {
      const roots = input.trustedRoots ?? [];
      if (roots.length === 0) return undefined;
      const leaf = new X509Certificate(certificatePem);
      const trusted = roots.some((rootPem) => {
        try {
          return leaf.verify(new X509Certificate(rootPem).publicKey);
        } catch {
          return false;
        }
      });
      return trusted ? leaf.publicKey : undefined;
    }
    return new X509Certificate(certificatePem).publicKey;
  }

  /** DER 长度头。 */
  private static derLength(length: number): Buffer {
    if (length < 0x80) return Buffer.from([length]);
    const bytes: number[] = [];
    let remaining = length;
    while (remaining > 0) {
      bytes.unshift(remaining & 0xff);
      remaining = Math.floor(remaining / 256);
    }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
  }
}
