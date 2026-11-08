#!/usr/bin/env node
/**
 * 独立回执复核器（M5 立信交付物 4 的 CLI 面）——**故意不 import 内核代码**。
 *
 * 为什么独立实现 JCS/SHA-256：复核器的可信度来自「不共享被复核方的代码路径」。
 * 与签发方共享实现 = 共享缺陷 = 变异类篡改（规范化分歧）不可检。本文件是
 * 「第三方能否离线复核」的可行性证明（`m5-offline-verify`），也是给外部复核者
 * 的参考实现；docs/RECEIPTS.md 记录与签发方实现的字段/字节对齐点。
 *
 * 零出网：不 import http/net/tls/fetch。**锚定不做 TSA 验签**：独立实现只做「令牌字节里是否含本回执
 * 载荷哈希」的形态 sanity，因此 anchored 恒 false、compliant 不可达，并在 warnings 里显式报
 * ANCHOR_UNVERIFIED。要真验签（messageImprint + CMS 签名）请用内核 AuditPacks.verify(..., anchorTrust)；
 * 本 CLI 的可信度来自不复用被复核方代码路径。
 *
 * 用法：
 *   node scripts/verifyReceipts.mjs <auditPack.json> [trustStore.json]
 *     auditPack.json  审计包（AuditPack 形态：{issuerId, exportedAt, receipts:[...]})
 *     trustStore.json 可选：{ "<kid>": "<SPKI PEM>" }
 *   退出码 0 = 复核通过；1 = 有问题（problems[] 逐条列出）。
 */
import { readFileSync } from 'node:fs';
import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto';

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

const GENESIS = '0'.repeat(64);

// ---- 复核 ----

const [packPath, trustPath] = process.argv.slice(2);
if (packPath === undefined) {
  console.error('用法: node scripts/verifyReceipts.mjs <auditPack.json> [trustStore.json]');
  process.exit(2);
}
const pack = JSON.parse(readFileSync(packPath, 'utf8'));
const trust = trustPath === undefined ? {} : JSON.parse(readFileSync(trustPath, 'utf8'));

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
  const round = JSON.parse(jcs(receipt.payload));
  if (jcs(round) !== jcs(receipt.payload)) {
    problems.push({ code: 'NOT_CANONICAL', seq, detail: 'payload 非 JCS 幂等形态' });
  }
  previous = hashOf(receipt.payload);

  let signatureChecked = false;
  let signatureValid = null;
  if (receipt.signature !== null) {
    const pem = trust[receipt.signature.kid];
    if (typeof pem === 'string') {
      signatureChecked = true;
      try {
        signatureValid = cryptoVerify(null, payloadBytes(receipt.payload), createPublicKey(pem), Buffer.from(receipt.signature.value, 'base64url'));
        if (!signatureValid) problems.push({ code: 'SIGNATURE_INVALID', seq, detail: `kid=${receipt.signature.kid}` });
      } catch (e) {
        signatureValid = false;
        problems.push({ code: 'SIGNATURE_INVALID', seq, detail: String(e).split('\n')[0] });
      }
    } else {
      problems.push({ code: 'UNPROVEN_ORIGIN', seq, detail: `信任根缺 kid=${receipt.signature.kid}` });
    }
  }
  // 锚定诚实化（2026-11-08 巡检 §5.3）：本 CLI 没有 CMS/TSA 验签器，**绝不把「有令牌」当「已锚定」。
  // anchorTokenContainsDigest 只是形态 sanity（令牌字节里出现载荷哈希），不作为合规依据。
  const anchorTokenPresent = Array.isArray(receipt.anchors) && receipt.anchors.length > 0;
  const digestBytes = Buffer.from(hashOf(receipt.payload), 'hex');
  const anchorTokenContainsDigest =
    anchorTokenPresent &&
    receipt.anchors.some((anchor) => {
      if (typeof anchor?.token !== 'string') return false;
      return Buffer.from(anchor.token, 'base64').includes(digestBytes);
    });
  if (!anchorTokenPresent) {
    problems.push({ code: 'NOT_ANCHORED', seq, detail: '无锚定（合规档必填）' });
  } else {
    warnings.push({
      code: 'ANCHOR_UNVERIFIED',
      seq,
      detail: '本 CLI 不做 RFC3161 验签：请用内核 AuditPacks.verify(..., anchorTrust) 复核锚定',
    });
  }
  verdicts.push({
    seq,
    receiptId: receipt.payload.receiptId,
    signatureChecked,
    signatureValid,
    anchored: false,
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
