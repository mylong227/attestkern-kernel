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
import type { TsaVerdict } from './tsaVerifier.ts';

// ---- 最小 JCS（RFC 8785）：与 src/kernel/receipts/jcs.ts 独立同义 ----

/** JSON 字符串转义表（RFC 8785 §3.2.2.2 的必转字符）。 */
const ESCAPES: Readonly<Record<string, string>> = { '"': '\\"', '\\': '\\\\', '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t' };

/** 回执签名信封里本脚本消费的字段（v2 才有 version/alg/kid）。 */
interface ReceiptSignature {
  /** 信封版本（2 = 覆盖信封头）。 */
  readonly version?: number;
  /** 算法标签。 */
  readonly alg?: string;
  /** 信任根 key id。 */
  readonly kid?: string;
  /** 签名值（base64url）。 */
  readonly value?: string;
}

/** 回执载荷（不透明 JSON 值；脚本只按字段名读取）。 */
interface ReceiptPayload {
  /** 单调序号。 */
  readonly seq?: unknown;
  /** 上一条回执哈希。 */
  readonly previousReceiptHash?: unknown;
  /** 回执签发方。 */
  readonly issuerId?: unknown;
  /** 回执 id。 */
  readonly receiptId?: unknown;
}

/** 回执锚定令牌（`kind` 目前只支持 rfc3161）。 */
interface ReceiptAnchor {
  /** 锚类型。 */
  readonly kind?: string;
  /** 令牌（base64）。 */
  readonly token?: string;
}

/** 一条回执（形状守卫通过后）。 */
interface ReceiptLike {
  /** 载荷。 */
  readonly payload: ReceiptPayload;
  /** 签名信封（未签名为 null）。 */
  readonly signature: ReceiptSignature | null;
  /** 锚定令牌。 */
  readonly anchors?: readonly ReceiptAnchor[];
}

/** 审计包容器里本脚本消费的字段。 */
interface AuditPackLike {
  /** 包签发方。 */
  readonly issuerId?: unknown;
  /** 回执数组（形状由守卫逐条收窄）。 */
  readonly receipts?: unknown;
}

/** 一条机读问题。 */
interface ReceiptProblem {
  /** 问题码。 */
  readonly code: string;
  /** 回执序号（原样透传）。 */
  readonly seq: unknown;
  /** 人读说明。 */
  readonly detail: string;
}

/** 一条机读警告（结构同上）。 */
type ReceiptWarning = ReceiptProblem;

/** 单条回执的复核结论。 */
interface ReceiptVerdictRow {
  /** 回执序号。 */
  readonly seq: unknown;
  /** 回执 id。 */
  readonly receiptId: unknown;
  /** 是否做了验签。 */
  readonly signatureChecked: boolean;
  /** 验签结论（未验证为 null）。 */
  readonly signatureValid: boolean | null;
  /** 锚定是否全部 verified。 */
  readonly anchored: boolean;
  /** 锚定状态串（未验签时缺省）。 */
  readonly anchorStatus?: string;
  /** 是否带锚定令牌。 */
  readonly anchorTokenPresent: boolean;
  /** 令牌字节里是否出现载荷摘要（形态 sanity，非合规依据）。 */
  readonly anchorTokenContainsDigest: boolean;
}

/** 最终回执（stdout JSON）。 */
interface ReceiptResult {
  /** 结构/链复核是否通过。 */
  readonly ok: boolean;
  /** 合规档（验签 + 锚定齐备）。 */
  readonly compliant: boolean;
  /** 回执数。 */
  readonly receiptCount: number;
  /** 是否全部做过验签。 */
  readonly signatureChecked: boolean;
  /** 问题。 */
  readonly problems: readonly ReceiptProblem[];
  /** 警告。 */
  readonly warnings: readonly ReceiptWarning[];
  /** 逐回执结论。 */
  readonly verdicts: readonly ReceiptVerdictRow[];
}

const str = (value: string): string => {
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

const num = (value: number): string => {
  if (Number.isNaN(value) || !Number.isFinite(value)) throw new Error(`非法数字 ${String(value)}`);
  return JSON.stringify(value);
}

const ser = (value: unknown): string => {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean': return value ? 'true' : 'false';
    case 'string': return str(value);
    case 'number': return num(value);
    case 'object': {
      if (Array.isArray(value)) return `[${value.map(ser).join(',')}]`;
      const entries = Object.entries(value).sort((left, right) =>
        left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0);
      const parts: string[] = [];
      for (const [k, v] of entries) {
        if (v === undefined) continue;
        parts.push(`${str(k)}:${ser(v)}`);
      }
      return `{${parts.join(',')}}`;
    }
    default: throw new Error(`类型 ${typeof value} 不是合法 JSON`);
  }
}

const jcs = ser;
const sha256Hex = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const payloadBytes = (payload: unknown): Buffer => Buffer.from(jcs(payload), 'utf8');
const hashOf = (payload: unknown): string => sha256Hex(payloadBytes(payload));
/**
 * 签名输入：v2 覆盖 `{v,alg,kid,payload}`（信封头也在签名内），v1（无 version）只覆盖 payload。
 * 与内核 `EnvelopeSignature.signedBytesOf` 同一语义（独立实现，不共享代码）。
 */
const signedBytesOf = (payload: unknown, signature: ReceiptSignature): Buffer =>
  Buffer.from(
    signature.version === 2
      ? jcs({ v: 2, alg: signature.alg, kid: signature.kid, payload })
      : jcs(payload),
    'utf8',
  );

/** 回执形状守卫（缺 payload / signature 形态非法 ⇒ MALFORMED_PACK，不裸解引用）。 */
const isReceiptLike = (value: unknown): value is ReceiptLike => {
  if (typeof value !== 'object' || value === null) return false;
  if (!('payload' in value) || !('signature' in value)) return false;
  const payload = value.payload;
  if (typeof payload !== 'object' || payload === null) return false;
  const signature = value.signature;
  return signature === null || (typeof signature === 'object' && signature !== null);
};

const GENESIS = '0'.repeat(64);

// ---- 复核 ----

/** TSA 选项（`--tsa-*`）。 */
interface TsaOptions {
  /** 信任材料路径。 */
  tsaTrust: string | undefined;
  /** 吊销签发者 PEM 路径。 */
  tsaIssuer: string | undefined;
  /** CRL 路径。 */
  tsaCrl: string | undefined;
  /** OCSP 响应路径。 */
  tsaOcsp: string | undefined;
}

const rawArgs = process.argv.slice(2);
const options: TsaOptions = { tsaTrust: undefined, tsaIssuer: undefined, tsaCrl: undefined, tsaOcsp: undefined };
const positional: string[] = [];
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
const pack: AuditPackLike = JSON.parse(readFileSync(packPath, 'utf8'));
const trust: Record<string, unknown> = trustPath === undefined ? {} : JSON.parse(readFileSync(trustPath, 'utf8'));

/**
 * 读取 TSA 信任材料：PEM 证书 / PEM 公钥 / `{kind:'chain',...}` JSON。
 * @param path 信任材料路径。
 * @returns Rfc3161Verifier 的 trust 输入。
 */
const loadTsaTrust = (path: string): unknown => {
  const text = readFileSync(path, 'utf8');
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    const parsed: unknown = JSON.parse(trimmed);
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

/** 吊销证据（独立复核器暂不校验，只透传给 TSA 复核器）。 */
interface TsaRevocationInput {
  /** CRL PEM/DER 文本。 */
  readonly crls?: readonly string[];
  /** OCSP 响应文本。 */
  readonly ocspResponses?: readonly string[];
}

let tsaTrust: unknown;
let tsaVerifier: typeof TsaVerifier | undefined;
let tsaRevocation: TsaRevocationInput | undefined;
let tsaIssuerPem: string | undefined;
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
  !receipts.every(isReceiptLike);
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

const problems: ReceiptProblem[] = [];
const warnings: ReceiptWarning[] = [];
const verdicts: ReceiptVerdictRow[] = [];
let previous = GENESIS;
/** 形状守卫已通过 ⇒ 每条都是回执形态（filter 收窄，不复制语义）。 */
const receiptList = receipts.filter(isReceiptLike);
receiptList.forEach((receipt, index) => {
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
  let signatureValid: boolean | null = null;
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
      // 信任根按 kid 查表（kid 缺失时 JS 属性访问会落到 'undefined' 键，String 保持同一口径）。
      const pem = trust[String(receipt.signature.kid)];
      if (typeof pem === 'string') {
        signatureChecked = true;
        try {
          const signatureValue = receipt.signature.value;
          if (typeof signatureValue !== 'string') throw new Error('签名值不是字符串');
          signatureValid = cryptoVerify(null, signedBytesOf(receipt.payload, receipt.signature), createPublicKey(pem), Buffer.from(signatureValue, 'base64url'));
          if (!signatureValid) problems.push({ code: 'SIGNATURE_INVALID', seq, detail: `kid=${String(receipt.signature.kid)}` });
        } catch (e) {
          signatureValid = false;
          problems.push({ code: 'SIGNATURE_INVALID', seq, detail: String(e).split('\n')[0] });
        }
      } else {
        warnings.push({ code: 'UNPROVEN_ORIGIN', seq, detail: `信任根缺 kid=${String(receipt.signature.kid)}` });
      }
    }
  }
  // 锚定诚实化：未传 --tsa-trust 时本 CLI **绝不把「有令牌」当「已锚定」**；
  // 传了才走内核 Rfc3161Verifier 做 imprint + CMS 签名验证。anchorTokenContainsDigest
  // 始终只是形态 sanity（令牌字节里出现载荷哈希），不作为合规依据。
  const anchors: readonly ReceiptAnchor[] = Array.isArray(receipt.anchors) ? receipt.anchors : [];
  const anchorTokenPresent = anchors.length > 0;
  const digestBytes = Buffer.from(hashOf(receipt.payload), 'hex');
  const anchorTokenContainsDigest =
    anchorTokenPresent &&
    anchors.some((anchor) => {
      if (typeof anchor?.token !== 'string') return false;
      return Buffer.from(anchor.token, 'base64').includes(digestBytes);
    });
  let anchored = false;
  let anchorStatus: string | undefined;
  if (!anchorTokenPresent) {
    warnings.push({ code: 'NOT_ANCHORED', seq, detail: '无锚定（合规档必填）' });
  } else if (tsaVerifier !== undefined) {
    const verdictsForAnchors: TsaVerdict[] = [];
    for (const anchor of anchors) {
      if (anchor.kind !== 'rfc3161' || typeof anchor.token !== 'string') {
        warnings.push({
          code: 'ANCHOR_UNSUPPORTED_HASH',
          seq,
          detail: `不支持的锚类型：${String(anchor.kind)}`,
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
const result: ReceiptResult = {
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
