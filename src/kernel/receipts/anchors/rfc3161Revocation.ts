/**
 * RFC 3161 锚定的**离线吊销证据**验证（CRL / OCSP）。
 *
 * 设计边界：复核器不出网；CRL / OCSP 响应由复核方带外提供，本类只做
 * 「签名 + 有效期 + 序列号」的本地验证，不发起任何网络请求。没有证据时返回
 * `checked:false`（绝不把「没查」说成「没吊销」）。
 *
 * 支持的最小形态：
 *  - X.509 CRL（PEM 或 base64 DER）：CertificateList → tbsCertList 签名、thisUpdate/
 *    nextUpdate 窗口、revokedCertificates 序列号；
 *  - OCSP BasicResponse（PEM 或 base64 DER）：responseStatus、BasicOCSPResponse 签名、
 *    SingleResponse 的 certStatus / thisUpdate / nextUpdate。
 *
 * 明确不做（如实）：CRL 分发点发现、OCSP nonce 回验、证书链内 responder 授权检查、
 * 增量 CRL / delta CRL。调用方给什么证据就验什么；给不出就 `checked:false`。
 */
import type { KeyObject } from 'node:crypto';
import { createHash, verify as cryptoVerify, X509Certificate } from 'node:crypto';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import { DerElement } from './derElement.ts';
import { Rfc3161Oids } from './rfc3161Oids.ts';
import type { Rfc3161RevocationEvidence } from "./rfc3161Revocation/rfc3161RevocationEvidence.ts";
export type { Rfc3161RevocationEvidence } from "./rfc3161Revocation/rfc3161RevocationEvidence.ts";
export type { Rfc3161RevocationInput } from "./rfc3161Revocation/rfc3161RevocationInput.ts";
export type { Rfc3161RevocationVerdict } from "./rfc3161Revocation/rfc3161RevocationVerdict.ts";

import type { Rfc3161RevocationInput } from "./rfc3161Revocation/rfc3161RevocationInput.ts";
import type { Rfc3161RevocationVerdict } from "./rfc3161Revocation/rfc3161RevocationVerdict.ts";
import type { EvidenceVerdict } from "./rfc3161Revocation/evidenceVerdict.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/**
 * 离线 CRL / OCSP 吊销检查器（纯静态）。
 */
export class Rfc3161Revocation {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 检查一组证据：任一有效证据判定吊销 ⇒ revoked；全部有效且均未吊销 ⇒ 未吊销；
   * 没有任何有效证据 ⇒ checked:false（fail-closed 的「未检查」，不冒充通过）。
   * @param evidence CRL / OCSP 证据。
   * @param input 叶子/签发者证书与 genTime。
   * @returns 吊销结论。
   */
  public static check(
    evidence: Rfc3161RevocationEvidence,
    input: Rfc3161RevocationInput,
  ): Rfc3161RevocationVerdict {
    let checked = false;
    let revoked = false;
    const details: string[] = [];
    for (const crl of evidence.crls ?? []) {
      const verdict = Rfc3161Revocation.checkCrl(crl, input);
      if (verdict.checked) checked = true;
      if (verdict.revoked) revoked = true;
      if (verdict.detail !== undefined) details.push(verdict.detail);
      if (revoked) return { checked, revoked, detail: details.join(`；`) };
    }
    for (const ocsp of evidence.ocspResponses ?? []) {
      const verdict = Rfc3161Revocation.checkOcsp(ocsp, input);
      if (verdict.checked) checked = true;
      if (verdict.revoked) revoked = true;
      if (verdict.detail !== undefined) details.push(verdict.detail);
      if (revoked) return { checked, revoked, detail: details.join(`；`) };
    }
    return {
      checked,
      revoked,
      ...(details.length > 0 ? { detail: details.join(`；`) } : {}),
    };
  }

  /**
   * 检查一份 CRL。
   * @param value CRL（PEM 或 base64 DER）。
   * @param input 叶子/签发者证书与 genTime。
   * @returns 单份结论。
   */
  public static checkCrl(value: string, input: Rfc3161RevocationInput): EvidenceVerdict {
    try {
      const leaf = new X509Certificate(input.leafCertificatePem);
      const issuer =
        input.issuerCertificatePem === undefined
          ? leaf
          : new X509Certificate(input.issuerCertificatePem);
      const der = Rfc3161Revocation.decode(value);
      const list = DerElement.parseSingle(der, 'CertificateList');
      DerElement.expect(list, 0x30, 'CertificateList');
      if (list.children.length < 3) throw new AttestError(ErrorCode.VERIFICATION_FAILED, `CertificateList 字段不足`);
      const tbs = DerElement.expect(list.children[0], 0x30, 'tbsCertList');
      const signatureAlgorithm = DerElement.expect(
        list.children[1],
        0x30,
        'CertificateList.signatureAlgorithm',
      );
      const signatureOid = DerElement.expect(
        signatureAlgorithm.children[0],
        0x06,
        'signatureAlgorithm.algorithm',
      ).oid();
      const signature = Rfc3161Revocation.bitStringOf(
        DerElement.expect(list.children[2], 0x03, 'CertificateList.signatureValue'),
      );
      if (!Rfc3161Revocation.verify(issuer.publicKey, tbs.encoded, signature, signatureOid)) {
        return { checked: false, revoked: false, detail: `CRL 签名验证失败` };
      }
      let cursor = 0;
      if (tbs.children[cursor]?.tag === 0xa0) cursor += 1; // version
      cursor += 1; // signature
      cursor += 1; // issuer
      const thisUpdate = Rfc3161Revocation.timeOf(tbs.children[cursor]);
      cursor += 1;
      let nextUpdate: Date | undefined;
      if (tbs.children[cursor]?.tag === 0x17 || tbs.children[cursor]?.tag === 0x18) {
        nextUpdate = Rfc3161Revocation.timeOf(tbs.children[cursor]);
        cursor += 1;
      }
      const genTime = input.genTime.getTime();
      if (genTime < thisUpdate.getTime()) {
        return { checked: false, revoked: false, detail: `CRL 尚未生效（genTime < thisUpdate）` };
      }
      if (nextUpdate !== undefined && genTime > nextUpdate.getTime()) {
        return { checked: false, revoked: false, detail: `CRL 已过期（genTime > nextUpdate）` };
      }
      const serial = Rfc3161Revocation.serialOf(leaf);
      const revokedSeqs = new Set<string>();
      const revokedList = tbs.children[cursor];
      if (revokedList !== undefined && revokedList.tag === 0x30) {
        for (const entry of revokedList.children) {
          const serialElement = entry.children[0];
          if (serialElement === undefined || serialElement.tag !== 0x02) continue;
          revokedSeqs.add(Rfc3161Revocation.hexOf(serialElement.content));
        }
      }
      return revokedSeqs.has(serial)
        ? { checked: true, revoked: true, detail: `CRL 命中序列号 ${String(serial)}` }
        : { checked: true, revoked: false };
    } catch (error) {
      return { checked: false, revoked: false, detail: `CRL 解析失败：${String(ErrorMessage.of(error))}` };
    }
  }

  /**
   * 检查一份 OCSP BasicResponse。
   * @param value OCSP 响应（PEM 或 base64 DER）。
   * @param input 叶子/签发者证书与 genTime。
   * @returns 单份结论。
   */
  public static checkOcsp(value: string, input: Rfc3161RevocationInput): EvidenceVerdict {
    try {
      const leaf = new X509Certificate(input.leafCertificatePem);
      const issuer =
        input.issuerCertificatePem === undefined
          ? leaf
          : new X509Certificate(input.issuerCertificatePem);
      const der = Rfc3161Revocation.decode(value);
      const response = DerElement.parseSingle(der, 'OCSPResponse');
      DerElement.expect(response, 0x30, 'OCSPResponse');
      const status = DerElement.expect(response.children[0], 0x0a, 'OCSPResponse.responseStatus');
      if (status.content.length === 0 || status.content[0] !== 0) {
        return { checked: false, revoked: false, detail: `OCSP responseStatus 非 successful` };
      }
      const responseBytes = response.children[1];
      if (responseBytes === undefined || !responseBytes.isContext(0)) {
        return { checked: false, revoked: false, detail: `OCSP 缺少 responseBytes` };
      }
      const bytes = DerElement.expect(responseBytes.children[0], 0x30, 'ResponseBytes');
      const type = DerElement.expect(bytes.children[0], 0x06, 'ResponseBytes.responseType').oid();
      if (type !== Rfc3161Oids.OCSP_BASIC) {
        return { checked: false, revoked: false, detail: `OCSP responseType 不受支持：${String(type)}` };
      }
      const basicBytes = DerElement.expect(
        bytes.children[1],
        0x04,
        'ResponseBytes.response',
      ).octetString();
      const basic = DerElement.parseSingle(basicBytes, 'BasicOCSPResponse');
      DerElement.expect(basic, 0x30, 'BasicOCSPResponse');
      const tbs = DerElement.expect(basic.children[0], 0x30, 'ResponseData');
      const signatureAlgorithm = DerElement.expect(
        basic.children[1],
        0x30,
        'BasicOCSPResponse.signatureAlgorithm',
      );
      const signatureOid = DerElement.expect(
        signatureAlgorithm.children[0],
        0x06,
        'signatureAlgorithm.algorithm',
      ).oid();
      const signature = Rfc3161Revocation.bitStringOf(
        DerElement.expect(basic.children[2], 0x03, 'BasicOCSPResponse.signature'),
      );
      if (!Rfc3161Revocation.verify(issuer.publicKey, tbs.encoded, signature, signatureOid)) {
        return { checked: false, revoked: false, detail: `OCSP 签名验证失败` };
      }
      let cursor = 0;
      if (tbs.children[cursor]?.tag === 0xa0) cursor += 1; // version
      cursor += 1; // responderID
      const producedAt = Rfc3161Revocation.timeOf(tbs.children[cursor]);
      cursor += 1;
      const responses = DerElement.expect(tbs.children[cursor], 0x30, 'ResponseData.responses');
      const serial = Rfc3161Revocation.serialOf(leaf);
      let matched = false;
      let revoked = false;
      for (const single of responses.children) {
        const certId = DerElement.expect(single.children[0], 0x30, 'SingleResponse.certID');
        const serialElement = certId.children[3];
        if (serialElement === undefined || serialElement.tag !== 0x02) continue;
        if (Rfc3161Revocation.hexOf(serialElement.content) !== serial) continue;
        matched = true;
        const certStatus = single.children[1];
        if (certStatus !== undefined && certStatus.isContext(1)) {
          revoked = true;
        } else if (certStatus !== undefined && certStatus.isContext(2)) {
          // 2026-11-12 审计 P2（M52）：OCSP `unknown`（RFC 6960 [2]）不是「未吊销」
          // ——「responder 不知道」绝不能说成「查过且未吊销」（本模块自己的军规）。
          // 如实返回 checked:false，让复核方按「没查」处理。
          return {
            checked: false,
            revoked: false,
            detail: `OCSP 响应为 unknown（responder 不认识该证书，serial=${String(serial)}）——「没查」不得当「未吊销」`,
          };
        }
        // 时间窗口：thisUpdate <= genTime <= nextUpdate（nextUpdate 可缺省）。
        const thisUpdate = Rfc3161Revocation.timeOf(single.children[2]);
        if (input.genTime.getTime() < thisUpdate.getTime()) {
          return { checked: false, revoked: false, detail: `OCSP 尚未生效（genTime < thisUpdate）` };
        }
        const nextUpdateField = single.children[3];
        if (nextUpdateField !== undefined && nextUpdateField.isContext(0)) {
          const nextUpdate = Rfc3161Revocation.timeOf(nextUpdateField.children[0]);
          if (input.genTime.getTime() > nextUpdate.getTime()) {
            return { checked: false, revoked: false, detail: `OCSP 已过期（genTime > nextUpdate）` };
          }
        }
      }
      if (!matched) return { checked: false, revoked: false, detail: `OCSP 未包含序列号 ${String(serial)}` };
      const age = input.genTime.getTime() - producedAt.getTime();
      if (age < -300_000) {
        return { checked: false, revoked: false, detail: `OCSP producedAt 晚于 genTime 超过 5 分钟` };
      }
      return revoked
        ? { checked: true, revoked: true, detail: `OCSP 命中序列号 ${String(serial)}` }
        : { checked: true, revoked: false };
    } catch (error) {
      return { checked: false, revoked: false, detail: `OCSP 解析失败：${String(ErrorMessage.of(error))}` };
    }
  }

  /**
   * 解 PEM / base64 DER。
   * @param value 输入文本。
   * @returns DER 字节。
   */
  private static decode(value: string): Buffer {
    const trimmed = value.trim();
    if (trimmed.includes('-----BEGIN')) {
      const base64 = trimmed
        .split('\n')
        .filter((line) => !line.startsWith('-----'))
        .join('')
        .replace(/\s+/gu, '');
      return Buffer.from(base64, 'base64');
    }
    return Buffer.from(trimmed.replace(/\s+/gu, ''), 'base64');
  }

  /**
   * 取 BIT STRING 的有效载荷（跳过 unused-bits 字节）。
   * @param element BIT STRING 元素。
   * @returns 签名字节。
   */
  private static bitStringOf(element: DerElement): Buffer {
    if (element.content.length < 2) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, `期望非空 BIT STRING`);
    }
    return element.content.subarray(1);
  }

  /**
   * 用信任公钥验证签名。
   * @param key 公钥。
   * @param data 签名覆盖字节。
   * @param signature 签名。
   * @param signatureOid 签名算法 OID。
   * @returns 是否通过。
   */
  private static verify(
    key: KeyObject,
    data: Buffer,
    signature: Buffer,
    signatureOid: string,
  ): boolean {
    const algorithm = Rfc3161Oids.signatureOf(signatureOid);
    if (algorithm === undefined) return false;
    try {
      return cryptoVerify(algorithm.hash, data, key, signature);
      // cryptoVerify 对 RSA 公钥 + 任意签名字节只返回 false；抛错仅来自密钥类型不匹配的证书，
      // 夹具无法生成非 RSA 证书（平台构造边界），保留兜底。
    /* v8 ignore next 3 */
    } catch {
      return false;
    }
  }

  /**
   * 解析 TIME 元素为时刻。
   * @param element UTCTime / GeneralizedTime 元素。
   * @returns 时刻。
   */
  private static timeOf(element: DerElement | undefined): Date {
    if (element === undefined) throw new AttestError(ErrorCode.INVALID_ARGUMENT, `TIME 字段缺失`);
    const text = element.time();
    const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.(\d{1,3}))?Z$/u.exec(text);
    // element.time() 已按同一形态校验（UTCTime 归一 / GeneralizedTime 原样），此处恒命中。
    /* v8 ignore next 1 */
    if (match === null) throw new AttestError(ErrorCode.VERIFICATION_FAILED, `TIME 格式不受支持：${String(text)}`);
    const millis = match[7] === undefined ? 0 : Number(match[7].padEnd(3, '0'));
    return new Date(
      Date.UTC(
        Number(match[1]),
        Number(match[2]) - 1,
        Number(match[3]),
        Number(match[4]),
        Number(match[5]),
        Number(match[6]),
        millis,
      ),
    );
  }

  /**
   * 证书序列号规范化（去前导零，小写）。
   * @param certificate 证书。
   * @returns 十六进制序列号。
   */
  private static serialOf(certificate: X509Certificate): string {
    return certificate.serialNumber.toLowerCase().replace(/^0+/u, '') || '0';
  }

  /**
   * INTEGER 内容规范化（去前导零，小写）。
   * @param content INTEGER 内容。
   * @returns 十六进制。
   */
  private static hexOf(content: Buffer): string {
    const hex = content.toString('hex').toLowerCase().replace(/^0+/u, '');
    return hex === '' ? '0' : hex;
  }

  /**
   * 计算证据的摘要（调用方可用于日志去重；不参与判定）。
   * @param value 证据文本。
   * @returns SHA-256 十六进制。
   */
  public static digestOf(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
  }
}
