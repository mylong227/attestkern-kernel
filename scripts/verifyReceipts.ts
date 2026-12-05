#!/usr/bin/env node
/**
 * 独立回执复核器（M5 立信交付物 4 的 CLI 面）——**故意不 import 内核代码**。
 *
 * 为什么独立实现 JCS/SHA-256：复核器的可信度来自「不共享被复核方的代码路径」。
 * 与签发方共享实现 = 共享缺陷 = 变异类篡改（规范化分歧）不可检。本文件是
 * 「第三方能否离线复核」的可行性证明（`m5-offline-verify`），也是给外部复核者
 * 的参考实现；docs/SECURITY.md 记录与签发方实现的字段/字节对齐点。
 *
 * 零出网：不 import http/net/tls/fetch，也**不 import 内核实现**。`--tsa-trust` 时使用同目录
 * 独立实现的 `TsaVerifier`（自解析 TimeStampResp/TSTInfo/SignerInfo，node:crypto 验签）；
 * 未传时只做令牌形态 sanity，anchored 恒 false、compliant 不可达，并显式报 ANCHOR_UNVERIFIED。
 * 边界：独立 TSA 复核器不校验证书吊销与完整时间窗口（需完整 PKI 栈）。
 *
 * 用法：
 *   node scripts/verifyReceipts.ts <auditPack.json> [trustStore.json]
 *     [--tsa-trust <pem|json>] [--tsa-issuer <pem>] [--tsa-crl <pem|der>] [--tsa-ocsp <der>]
 *     auditPack.json  审计包（AuditPack 形态：{issuerId, exportedAt, receipts:[...]})
 *     trustStore.json 可选：{ "<kid>": "<SPKI PEM>" }
 *     --tsa-trust     可选：TSA 信任材料（PEM 证书/公钥，或 {kind:'chain',...} JSON）
 *     --tsa-issuer    可选：吊销证据的签发者证书 PEM（独立复核器暂不消费）
 *     --tsa-crl / --tsa-ocsp 可选：离线吊销证据（独立复核器暂不校验吊销）
 *   退出码 0 = 结构/链复核通过；合规（验签 + 锚定）另见 compliant。
 */
import { readFileSync } from 'node:fs';
import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto';
import { TsaVerifier } from './tsaVerifier.ts';

// ---- 最小 JCS（RFC 8785）：与 src/kernel/receipts/jcs.ts 独立同义 ----

const ESCAPES = { '"': '\\"', '\\': '\\\\', '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t' };

const str = (value) => {
  let out = '"';
  for (const ch of value) {
    const esc = ESCAPES[ch];
    if (esc !== undefined) { out += esc; continue; }
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20) { out += `\\u${code.toString(16).padStart(4, '0')}`; continue; }
    out += ch;
  }
  return `${out}"`;
}

const num = (value) => {
  if (Number.isNaN(value) || !Number.isFinite(value)) throw new Error(`非法数字 ${String(value)}`);
  return JSON.stringify(value);
}

const ser = (value) => {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean': return value ? 'true' : 'false';
    case 'string': return str(value);
    case 'number': return num(value);
    case 'object': {
      if (Array.isArray(value)) return `[${value.map(ser).join(',')}]`;
      const keys = Object.keys(value).sort();
      const parts = [];
      for (const k of keys) {
        if (value[k] === undefined) continue;
        parts.push(`${str(k)}:${ser(value[k])}`);
      }
      return `{${parts.join(',')}}`;
    }
    default: throw new Error(`类型 ${typeof value} 不是合法 JSON`);
  }
}

const jcs = ser;
const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');
const payloadBytes = (payload) => Buffer.from(jcs(payload), 'utf8');
const hashOf = (payload) => sha256Hex(payloadBytes(payload));
/**
 * 签名输入：v2 覆盖 `{v,alg,kid,payload}`（信封头也在签名内），v1（无 version）只覆盖 payload。
 * 与内核 `EnvelopeSignature.signedBytesOf` 同一语义（独立实现，不共享代码）。
 */
const signedBytesOf = (payload, signature) =>
  Buffer.from(
    signature !== null && signature.version === 2
      ? jcs({ v: 2, alg: signature.alg, kid: signature.kid, payload })
      : jcs(payload),
    'utf8',
  );

const GENESIS = '0'.repeat(64);

// ---- 复核 ----

const rawArgs = process.argv.slice(2);
const options = { tsaTrust: undefined, tsaIssuer: undefined, tsaCrl: undefined, tsaOcsp: undefined };
const positional = [];
for (let index = 0; index < rawArgs.length; index += 1) {
  const arg = rawArgs[index];
  const value = rawArgs[index + 1];
  if (arg === '--tsa-trust') {
    options.tsaTrust = value;
    index += 1;
    continue;
  }
  if (arg === '--tsa-issuer') {
    options.tsaIssuer = value;
    index += 1;
    continue;
  }
  if (arg === '--tsa-crl') {
    options.tsaCrl = value;
    index += 1;
    continue;
  }
  if (arg === '--tsa-ocsp') {
    options.tsaOcsp = value;
    index += 1;
    continue;
  }
  if (!arg.startsWith('--')) positional.push(arg);
}
const [packPath, trustPath] = positional;
if (packPath === undefined) {
  console.error(
    '用法: node scripts/verifyReceipts.ts <auditPack.json> [trustStore.json] ' +
      '[--tsa-trust <pem|json>] [--tsa-issuer <pem>] [--tsa-crl <pem|der>] [--tsa-ocsp <der>]',
  );
  process.exit(2);
}
const pack = JSON.parse(readFileSync(packPath, 'utf8'));
const trust = trustPath === undefined ? {} : JSON.parse(readFileSync(trustPath, 'utf8'));

/**
 * 读取 TSA 信任材料：PEM 证书 / PEM 公钥 / `{kind:'chain',...}` JSON。
 * @param {string} path 信任材料路径。
 * @returns {object} Rfc3161Verifier 的 trust 输入。
 */
const loadTsaTrust = (path) => {
  const text = readFileSync(path, 'utf8');
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed);
    if (parsed === null || typeof parsed !== 'object') {
      throw new Error('--tsa-trust JSON 必须是对象');
    }
    return parsed;
  }
  if (text.includes('BEGIN CERTIFICATE')) {
    return { kind: 'certificate', certificatePem: text };
  }
  if (text.includes('BEGIN PUBLIC KEY')) {
    return { kind: 'spki', publicKeyPem: text };
  }
  throw new Error('--tsa-trust 只接受 PEM 证书/公钥或 {kind:"chain",...} JSON');
};

let tsaTrust;
let tsaVerifier;
let tsaRevocation;
let tsaIssuerPem;
if (options.tsaTrust !== undefined) {
  try {
    tsaTrust = loadTsaTrust(options.tsaTrust);
    tsaIssuerPem =
      options.tsaIssuer === undefined ? undefined : readFileSync(options.tsaIssuer, 'utf8');
    if (options.tsaCrl !== undefined || options.tsaOcsp !== undefined) {
      tsaRevocation = {
        ...(options.tsaCrl !== undefined
          ? { crls: [readFileSync(options.tsaCrl, 'utf8')] }
          : {}),
        ...(options.tsaOcsp !== undefined
          ? { ocspResponses: [readFileSync(options.tsaOcsp, 'utf8')] }
          : {}),
      };
    }
    tsaVerifier = TsaVerifier;
  } catch (error) {
    console.error(
      `[verifyReceipts] --tsa-trust 不可用：${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(2);
  }
}

// fail-closed（2026-11-08 审计 P3）：空包过去 `ok = problems.length === 0` 判 true、退出 0，
// 只在 JSON 里写 compliant:false——调用方看退出码会当成「复核通过」。空包不是「没有失败」，
// 而是「没有可复核的内容」：显式红并给机读原因。
const receipts = Array.isArray(pack.receipts) ? pack.receipts : [];
if (receipts.length === 0) {
  console.log(
    JSON.stringify(
      {
        ok: false,
        compliant: false,
        receiptCount: 0,
        signatureChecked: false,
        problems: [
          {
            code: 'EMPTY_PACK',
            detail: '审计包 receipts 缺失或为空——空包不能视为复核通过（fail-closed）',
          },
        ],
        verdicts: [],
      },
      null,
      2,
    ),
  );
  process.exit(1);
}

// 形状守卫（与内核同口径）：缺 issuerId / receipt 非对象 / signature 形态非法时
// 不得靠裸解引用抛 TypeError，也不得把「缺签名键」当未签名静默放行。
const malformed =
  typeof pack.issuerId !== 'string' ||
  pack.issuerId === '' ||
  receipts.some((receipt) =>
    receipt === null ||
    typeof receipt !== 'object' ||
    typeof receipt.payload !== 'object' ||
    receipt.payload === null ||
    (receipt.signature !== null &&
      (typeof receipt.signature !== 'object' || receipt.signature === null)),
  );
if (malformed) {
  console.log(
    JSON.stringify(
      {
        ok: false,
        compliant: false,
        receiptCount: receipts.length,
        signatureChecked: false,
        problems: [
          {
            code: 'MALFORMED_PACK',
            detail: '审计包形状非法（缺 issuerId / receipt.payload / signature 形态不符）——拒绝复核',
          },
        ],
        verdicts: [],
      },
      null,
      2,
    ),
  );
  process.exit(1);
}

const problems = [];
const warnings = [];
const verdicts = [];
let previous = GENESIS;
receipts.forEach((receipt, index) => {
  const expected = index + 1;
  const seq = receipt.payload.seq;
  if (seq !== expected) {
    problems.push({ code: 'SEQ_GAP', seq, detail: `期望 ${String(expected)} 读到 ${String(seq)}` });
  }
  if (receipt.payload.previousReceiptHash !== previous) {
    problems.push({ code: 'CHAIN_BREAK', seq, detail: 'previousReceiptHash 与链尾不一致' });
  }
  // 签发方标签（与内核 ISSUER_MISMATCH 同口径）：重贴 issuer 的包不得被 CLI 判绿。
  // 只为「载荷自带 issuerId」的回执比对（历史包可能没有该字段，缺失不等于不一致）。
  if (typeof receipt.payload.issuerId === 'string' && receipt.payload.issuerId !== pack.issuerId) {
    problems.push({
      code: 'ISSUER_MISMATCH',
      seq,
      detail: `回执签发方 ${String(receipt.payload.issuerId)} 与包 issuer ${String(pack.issuerId)} 不一致`,
    });
  }
  const round = JSON.parse(jcs(receipt.payload));
  if (jcs(round) !== jcs(receipt.payload)) {
    problems.push({ code: 'NOT_CANONICAL', seq, detail: 'payload 非 JCS 幂等形态' });
  }
  previous = hashOf(receipt.payload);

  let signatureChecked = false;
  let signatureValid = null;
  if (receipt.signature !== null) {
    if (receipt.signature.alg !== 'EdDSA') {
      // 算法标签不是 EdDSA ⇒ 不可信（本 CLI 只实现 Ed25519），不得继续「照 Ed25519 验」。
      signatureChecked = true;
      signatureValid = false;
      problems.push({
        code: 'SIGNATURE_INVALID',
        seq,
        detail: `签名算法标签 ${String(receipt.signature.alg)} 不是 EdDSA`,
      });
    } else {
      const pem = trust[receipt.signature.kid];
      if (typeof pem === 'string') {
        signatureChecked = true;
        try {
          signatureValid = cryptoVerify(null, signedBytesOf(receipt.payload, receipt.signature), createPublicKey(pem), Buffer.from(receipt.signature.value, 'base64url'));
          if (!signatureValid) problems.push({ code: 'SIGNATURE_INVALID', seq, detail: `kid=${receipt.signature.kid}` });
        } catch (e) {
          signatureValid = false;
          problems.push({ code: 'SIGNATURE_INVALID', seq, detail: String(e).split('\n')[0] });
        }
      } else {
        warnings.push({ code: 'UNPROVEN_ORIGIN', seq, detail: `信任根缺 kid=${receipt.signature.kid}` });
      }
    }
  }
  // 锚定诚实化：未传 --tsa-trust 时本 CLI **绝不把「有令牌」当「已锚定」**；
  // 传了才走内核 Rfc3161Verifier 做 imprint + CMS 签名验证。anchorTokenContainsDigest
  // 始终只是形态 sanity（令牌字节里出现载荷哈希），不作为合规依据。
  const anchorTokenPresent = Array.isArray(receipt.anchors) && receipt.anchors.length > 0;
  const digestBytes = Buffer.from(hashOf(receipt.payload), 'hex');
  const anchorTokenContainsDigest =
    anchorTokenPresent &&
    receipt.anchors.some((anchor) => {
      if (typeof anchor?.token !== 'string') return false;
      return Buffer.from(anchor.token, 'base64').includes(digestBytes);
    });
  let anchored = false;
  let anchorStatus;
  if (!anchorTokenPresent) {
    warnings.push({ code: 'NOT_ANCHORED', seq, detail: '无锚定（合规档必填）' });
  } else if (tsaVerifier !== undefined) {
    const verdictsForAnchors = [];
    for (const anchor of receipt.anchors) {
      if (anchor?.kind !== 'rfc3161' || typeof anchor.token !== 'string') {
        warnings.push({
          code: 'ANCHOR_UNSUPPORTED_HASH',
          seq,
          detail: `不支持的锚类型：${String(anchor?.kind)}`,
        });
        continue;
      }
      const verdict = tsaVerifier.verify(anchor.token, payloadBytes(receipt.payload), {
        trust: tsaTrust,
        ...(tsaRevocation !== undefined ? { revocation: tsaRevocation } : {}),
        ...(tsaIssuerPem !== undefined ? { revocationIssuerPem: tsaIssuerPem } : {}),
      });
      verdictsForAnchors.push(verdict);
      if (verdict.status !== 'verified') {
        warnings.push({
          code: verdict.problems[0]?.code ?? 'ANCHOR_UNTRUSTED',
          seq,
          detail: verdict.problems[0]?.detail ?? `锚定状态 ${verdict.status}`,
        });
      }
    }
    anchored =
      verdictsForAnchors.length > 0 &&
      verdictsForAnchors.every((verdict) => verdict.status === 'verified');
    anchorStatus = verdictsForAnchors.map((verdict) => verdict.status).join(',');
  } else {
    warnings.push({
      code: 'ANCHOR_UNVERIFIED',
      seq,
      detail:
        '未传 --tsa-trust：本 CLI 不做 RFC3161 验签；传 --tsa-trust <pem|json> 可做 CMS 验签',
    });
  }
  verdicts.push({
    seq,
    receiptId: receipt.payload.receiptId,
    signatureChecked,
    signatureValid,
    anchored,
    ...(anchorStatus !== undefined ? { anchorStatus } : {}),
    anchorTokenPresent,
    anchorTokenContainsDigest,
  });
});

const receiptCount = receipts.length;
const ok = problems.length === 0;
const compliant = ok && receiptCount > 0 && verdicts.every((v) => v.anchored && v.signatureChecked && v.signatureValid === true);
const result = {
  ok,
  compliant,
  receiptCount,
  signatureChecked: receiptCount > 0 && verdicts.every((v) => v.signatureChecked),
  problems,
  warnings,
  verdicts,
};
console.log(JSON.stringify(result, null, 2));
process.exit(ok ? 0 : 1);
