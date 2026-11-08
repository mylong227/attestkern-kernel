import { DerElement } from './derElement.ts';
import { DerError } from './derError.ts';
import { Rfc3161Oids } from './rfc3161Oids.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';



/** PKIStatusInfo（只取 status；其余字段允许存在但忽略）。 */
export interface ParsedResponse {
  readonly status: number;
  readonly statusName: string;
  readonly token: DerElement | undefined;
}



/** TSTInfo 中验证所需的字段。 */
export interface ParsedTstInfo {
  readonly policyOid: string;
  readonly hashAlgorithmOid: string;
  readonly hashedMessage: Buffer;
  readonly genTime: string;
  /** TSTInfo.nonce（规范化十六进制；未携带时 undefined）。 */
  readonly nonce?: string | undefined;
  /** genTime 声明精度（毫秒：整秒 1000 / 毫秒 1）。 */
  readonly genTimePrecisionMs: number;
}



/** SignerInfo 中验证所需的字段（算法 OID 保留原始值，支持性由调用处判定）。 */
export interface ParsedSignerInfo {
  readonly digestAlgorithmOid: string;
  readonly signatureAlgorithmOid: string;
  readonly signedAttrs: DerElement | undefined;
  readonly signature: Buffer;
}



/** SignedData 中验证所需的字段。 */
export interface ParsedSignedData {
  readonly eContent: Buffer;
  readonly signerInfo: ParsedSignerInfo;
}

/**
 * RFC 3161 令牌的 DER / CMS / TSTInfo **解析器**（从 Rfc3161Verifier 拆出的纯解析层）。
 *
 * 只做「字节 → 结构化事实」：规范 base64 校验、TimeStampResp、SignedData、SignerInfo、
 * TSTInfo。不验签、不判信任、不构造结论；验证策略全部留在 Rfc3161Verifier。
 */
export class Rfc3161TokenParser {

  /** 令牌字节上限（1 MiB）：超过直接 malformed，不解析。 */
  public static readonly MAX_TOKEN_BYTES = 1_048_576;



  /** 规范 base64（长度必须是 4 的倍数，尾部至多两个 `=`）。 */
  private static readonly BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;



  /** PKIStatusInfo.status 名称（RFC 3161 §2.4.2）。 */
  private static readonly STATUS_NAMES: Readonly<Record<number, string>> = {
    0: 'granted',
    1: 'grantedWithMods',
    2: 'rejection',
    3: 'waiting',
    4: 'revocationWarning',
    5: 'revocationNotification',
  };

  private constructor() {}



  /**
   * 解码并检查令牌 base64（规范编码 + 1 MiB 上限）。
   * @param tokenBase64 令牌 base64。
   * @returns 原始字节。
   * @throws DerError 非法 base64 / 空 / 超限时抛出。
   */
  public static decodeToken(tokenBase64: string): Buffer {
    const text = tokenBase64.trim();
    if (text.length === 0) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.decodeToken.error.1'));
    }
    const maxBase64Length = Math.ceil((Rfc3161TokenParser.MAX_TOKEN_BYTES * 4) / 3) + 4;
    if (text.length > maxBase64Length) {
      throw new DerError(
        KernelTexts.get('rfc3161Verifier.decodeToken.error.2', { arg0: String(text.length), arg1: String(Rfc3161TokenParser.MAX_TOKEN_BYTES) }),
      );
    }
    if (text.length % 4 !== 0 || !Rfc3161TokenParser.BASE64_PATTERN.test(text)) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.decodeToken.error.3'));
    }
    const bytes = Buffer.from(text, 'base64');
    if (bytes.length === 0) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.decodeToken.error.4'));
    }
    if (bytes.length > Rfc3161TokenParser.MAX_TOKEN_BYTES) {
      throw new DerError(
        KernelTexts.get('rfc3161Verifier.decodeToken.error.5', { arg0: String(bytes.length), arg1: String(Rfc3161TokenParser.MAX_TOKEN_BYTES) }),
      );
    }
    if (bytes.toString('base64') !== text) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.decodeToken.error.6'));
    }
    return bytes;
  }



  /**
   * 解析 TimeStampResp（status + 可选 token）。
   * @param bytes 令牌原始字节。
   * @returns status/statusName/token。
   * @throws DerError 结构畸形时抛出。
   */
  public static parseResponse(bytes: Buffer): ParsedResponse {
    const response = DerElement.parseSingle(bytes, 'TimeStampResp');
    DerElement.expect(response, 0x30, 'TimeStampResp');
    if (response.children.length === 0) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseResponse.error.1'));
    }
    if (response.children.length > 2) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseResponse.error.2'));
    }
    const statusInfo = DerElement.expect(response.children[0], 0x30, 'PKIStatusInfo');
    const status = DerElement.expect(statusInfo.children[0], 0x02, 'PKIStatusInfo.status').integer();
    const token =
      response.children[1] === undefined
        ? undefined
        : DerElement.expect(response.children[1], 0x30, 'TimeStampToken');
    return { status, statusName: Rfc3161TokenParser.statusNameOf(status), token };
  }



  /**
   * 解析 TimeStampToken 的 CMS SignedData 与唯一 SignerInfo。
   * @param token TimeStampToken 元素。
   * @returns eContent 字节 + SignerInfo。
   * @throws DerError 结构畸形或签名者数量不为 1 时抛出。
   */
  public static parseSignedData(token: DerElement): ParsedSignedData {
    const contentInfo = DerElement.expect(token, 0x30, 'ContentInfo');
    if (contentInfo.children.length !== 2) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseSignedData.error.1'));
    }
    const contentType = DerElement.expect(
      contentInfo.children[0],
      0x06,
      'ContentInfo.contentType',
    ).oid();
    if (contentType !== Rfc3161Oids.SIGNED_DATA) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseSignedData.error.2', { arg0: String(contentType) }));
    }
    const explicit = contentInfo.children[1];
    if (explicit === undefined || !explicit.isContext(0) || !explicit.constructed) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseSignedData.error.3'));
    }
    const signedData = DerElement.expect(explicit.children[0], 0x30, 'SignedData');
    const fields = signedData.children;
    if (fields.length < 4) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseSignedData.error.4'));
    }
    DerElement.expect(fields[0], 0x02, 'SignedData.version');
    DerElement.expect(fields[1], 0x31, 'SignedData.digestAlgorithms');
    const encap = DerElement.expect(fields[2], 0x30, 'SignedData.encapContentInfo');
    let cursor = 3;
    if (fields[cursor] !== undefined && fields[cursor]!.isContext(0)) cursor += 1; // certificates
    if (fields[cursor] !== undefined && fields[cursor]!.isContext(1)) cursor += 1; // crls
    const signerInfos = DerElement.expect(fields[cursor], 0x31, 'SignedData.signerInfos');
    if (cursor !== fields.length - 1) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseSignedData.error.5'));
    }
    if (signerInfos.children.length !== 1) {
      throw new DerError(
        KernelTexts.get('rfc3161Verifier.parseSignedData.error.6', { arg0: String(signerInfos.children.length) }),
      );
    }
    const eContent = Rfc3161TokenParser.parseEncapContent(encap);
    const signerInfo = Rfc3161TokenParser.parseSignerInfo(signerInfos.children[0]!);
    return { eContent, signerInfo };
  }



  /**
   * 解析 EncapsulatedContentInfo，取出 eContent 原始字节。
   * @param encap EncapsulatedContentInfo 元素。
   * @returns TSTInfo DER 字节。
   * @throws DerError eContentType 不是 id-ct-TSTInfo 或 eContent 缺失/错型时抛出。
   */
  private static parseEncapContent(encap: DerElement): Buffer {
    if (encap.children.length !== 2) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseEncapContent.error.1'));
    }
    const eContentType = DerElement.expect(
      encap.children[0],
      0x06,
      'EncapsulatedContentInfo.eContentType',
    ).oid();
    if (eContentType !== Rfc3161Oids.TST_INFO) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseEncapContent.error.2', { arg0: String(eContentType) }));
    }
    const wrapper = encap.children[1]!;
    if (!wrapper.isContext(0) || !wrapper.constructed || wrapper.children.length !== 1) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseEncapContent.error.3'));
    }
    return DerElement.expect(wrapper.children[0], 0x04, 'eContent').octetString();
  }



  /**
   * 解析 SignerInfo（version/sid/digestAlgorithm/[signedAttrs]/signatureAlgorithm/signature）。
   * @param element SignerInfo 元素。
   * @returns 算法 OID、signedAttrs（若有）与签名字节。
   * @throws DerError 结构畸形时抛出。
   */
  private static parseSignerInfo(element: DerElement): ParsedSignerInfo {
    const fields = element.children;
    let cursor = 0;
    DerElement.expect(fields[cursor], 0x02, 'SignerInfo.version');
    cursor += 1;
    const sid = fields[cursor];
    if (sid === undefined) throw new DerError(KernelTexts.get('rfc3161Verifier.parseSignerInfo.error.1'));
    if (sid.tag !== 0x30 && !sid.isContext(0)) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseSignerInfo.error.2'));
    }
    if (sid.tag === 0x30 && sid.children.length !== 2) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseSignerInfo.error.3'));
    }
    cursor += 1;
    const digest = DerElement.expect(fields[cursor], 0x30, 'SignerInfo.digestAlgorithm');
    const digestAlgorithmOid = DerElement.expect(
      digest.children[0],
      0x06,
      'digestAlgorithm.algorithm',
    ).oid();
    cursor += 1;
    let signedAttrs: DerElement | undefined;
    if (fields[cursor] !== undefined && fields[cursor]!.isContext(0)) {
      signedAttrs = fields[cursor];
      cursor += 1;
    }
    const signatureAlgorithm = DerElement.expect(
      fields[cursor],
      0x30,
      'SignerInfo.signatureAlgorithm',
    );
    const signatureAlgorithmOid = DerElement.expect(
      signatureAlgorithm.children[0],
      0x06,
      'signatureAlgorithm.algorithm',
    ).oid();
    cursor += 1;
    const signature = DerElement.expect(fields[cursor], 0x04, 'SignerInfo.signature');
    cursor += 1;
    if (fields[cursor] !== undefined && fields[cursor]!.isContext(1)) cursor += 1; // unsignedAttrs
    if (cursor !== fields.length) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseSignerInfo.error.4'));
    }
    return {
      digestAlgorithmOid,
      signatureAlgorithmOid,
      signedAttrs,
      signature: signature.octetString(),
    };
  }



  /**
   * 解析 TSTInfo（version/policy/messageImprint/serialNumber/genTime；其余可选字段忽略）。
   * @param bytes eContent 原始字节（TSTInfo DER）。
   * @returns 验证所需字段。
   * @throws DerError 结构畸形或 version ≠ 1 时抛出。
   */
  public static parseTstInfo(bytes: Buffer): ParsedTstInfo {
    const tstInfo = DerElement.parseSingle(bytes, 'TSTInfo');
    DerElement.expect(tstInfo, 0x30, 'TSTInfo');
    if (tstInfo.children.length < 5) {
      throw new DerError(
        KernelTexts.get('rfc3161Verifier.parseTstInfo.error.1'),
      );
    }
    const version = DerElement.expect(tstInfo.children[0], 0x02, 'TSTInfo.version').integer();
    if (version !== 1) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseTstInfo.error.2', { arg0: String(version) }));
    }
    const policyOid = DerElement.expect(tstInfo.children[1], 0x06, 'TSTInfo.policy').oid();
    const imprint = DerElement.expect(tstInfo.children[2], 0x30, 'TSTInfo.messageImprint');
    if (imprint.children.length !== 2) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.parseTstInfo.error.3'));
    }
    const algorithm = DerElement.expect(
      imprint.children[0],
      0x30,
      'messageImprint.hashAlgorithm',
    );
    const hashAlgorithmOid = DerElement.expect(
      algorithm.children[0],
      0x06,
      'hashAlgorithm.algorithm',
    ).oid();
    const hashedMessage = DerElement.expect(
      imprint.children[1],
      0x04,
      'messageImprint.hashedMessage',
    ).octetString();
    DerElement.expect(tstInfo.children[3], 0x02, 'TSTInfo.serialNumber');
    const genTime = DerElement.expect(tstInfo.children[4], 0x18, 'TSTInfo.genTime').generalizedTime();
    const fraction = /\.(\d{1,3})Z$/u.exec(genTime)?.[1];
    const genTimePrecisionMs = fraction === undefined ? 1000 : 10 ** (3 - fraction.length);
    let nonce: string | undefined;
    for (const child of tstInfo.children.slice(5)) {
      // TSTInfo 的可选字段顺序固定：accuracy(SEQUENCE) / ordering(BOOLEAN) /
      // nonce(INTEGER) / tsa([0]) / extensions([1])。只取 nonce，其它忽略。
      if (child.tag === 0x02 && child.constructed === false) {
        nonce = Rfc3161TokenParser.nonceOf(child.content);
        break;
      }
    }
    return { policyOid, hashAlgorithmOid, hashedMessage, genTime, genTimePrecisionMs, ...(nonce !== undefined ? { nonce } : {}) };
  }



  /**
   * INTEGER 内容 → 规范化十六进制（去前导零；0 记作 `'0'`）。
   * @param content INTEGER 的原始内容字节。
   * @returns 十六进制字符串。
   */
  private static nonceOf(content: Buffer): string {
    const hex = content.toString('hex').replace(/^0+/u, '');
    return hex === '' ? '0' : hex;
  }



  /**
   * status 数值 → 名称。
   * @param status PKIStatusInfo.status。
   * @returns 名称（未知值给 `unknown(N)`，不伪造）。
   */
  private static statusNameOf(status: number): string {
    return Rfc3161TokenParser.STATUS_NAMES[status] ?? `unknown(${String(status)})`;
  }



  /**
   * 取 signedAttrs 中 id-messageDigest 属性的值（CMS 强制存在）。
   * @param signedAttrs signedAttrs 元素（[0] IMPLICIT SET OF Attribute）。
   * @returns messageDigest 的 OCTET STRING 内容。
   * @throws DerError 结构畸形、缺失或值数量不为 1 时抛出。
   */
  public static messageDigestOf(signedAttrs: DerElement): Buffer {
    if (!signedAttrs.isContext(0) || !signedAttrs.constructed) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.messageDigestOf.error.1'));
    }
    for (const attribute of signedAttrs.children) {
      const type = DerElement.expect(attribute.children[0], 0x06, 'Attribute.attrType').oid();
      if (type !== Rfc3161Oids.MESSAGE_DIGEST) continue;
      const values = DerElement.expect(attribute.children[1], 0x31, 'Attribute.attrValues');
      if (values.children.length !== 1) {
        throw new DerError(KernelTexts.get('rfc3161Verifier.messageDigestOf.error.2'));
      }
      return DerElement.expect(values.children[0], 0x04, 'messageDigest').octetString();
    }
    throw new DerError(KernelTexts.get('rfc3161Verifier.messageDigestOf.error.3'));
  }



  /**
   * 把 signedAttrs 还原为**签名输入**（DER `SET OF Attribute`，tag 0x31）。
   *
   * CMS 规定：signedAttrs 的签名覆盖其 DER 编码，但 SignerInfo 里该字段以
   * `[0] IMPLICIT`（0xA0）出现；签名输入必须把标签换回 SET（0x31），内容不变。
   * @param signedAttrs signedAttrs 元素。
   * @returns 用于 verify 的字节。
   * @throws DerError 不是 [0] 构造集时抛出。
   */
  public static signedAttrsBytes(signedAttrs: DerElement): Buffer {
    if (!signedAttrs.isContext(0) || !signedAttrs.constructed) {
      throw new DerError(KernelTexts.get('rfc3161Verifier.signedAttrsBytes.error.1'));
    }
    return Buffer.concat([
      Buffer.from([0x31]),
      Rfc3161TokenParser.derLength(signedAttrs.content.length),
      signedAttrs.content,
    ]);
  }



  /**
   * DER 长度头（最小编码：< 128 用单字节，否则长式）。
   * @param length 内容长度。
   * @returns 长度头字节。
   */
  private static derLength(length: number): Buffer {
    if (length < 0x80) return Buffer.from([length]);
    const bytes: number[] = [];
    let value = length;
    while (value > 0) {
      bytes.unshift(value & 0xff);
      value = Math.floor(value / 256);
    }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
  }
}

