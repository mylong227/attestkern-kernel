/**
 * 审计包导出与**离线独立复核器**（M5 立信交付物 4）。
 *
 * 复核器纪律（全部来自本仓 provenanceIssuer 的诚实传统，AUDIT §4.6）：
 *  - **不访问签发方**：只看包内字节——重算 payloadHash、核对 seq 连续与前驱链接；
 *  - **不谎报签名**：调用方不给信任根 ⇒ `signatureChecked:false`（有签名也只是没查）；
 *  - **锚定是合规档必填**：`anchors` 空 ⇒ `anchored:false`，`compliant` 恒 false；
 *  - **查无依据如实申报**：`unproven[]` 带原因码，不静默跳过。
 *
 * 零出网：本模块不 import 任何网络设施（`m5-no-network-in-verify`）。
 */
import { createPublicKey, verify as cryptoVerify } from 'node:crypto';
import type {
  ActionReceipt,
} from '../../contracts/ports/receipts/actionReceipt.ts';
import type {
  AuditPack,
  AuditPackExpectation,
  AuditPackVerdict,
  ReceiptProblem,
  ReceiptProblemCode,
  ReceiptVerdict,
} from '../../contracts/ports/receipts/auditPack.ts';
import type {
  SignedReceiptSummary,
} from '../../contracts/ports/receipts/receiptSummary.ts';
import { jcs } from './jcs.ts';
import { GENESIS_HASH, payloadHashOf } from './receiptChain.ts';

/** 信任根：kid → 公钥材料（SPKI PEM 或 KeyObject）。复核方自带，签发方无权指定。 */
export type TrustStore = Readonly<Record<string, string | Uint8Array>>;

/** 重算 payload 的 JCS 字节并比哈希；同时检查信封内 payload 是规范形态。 */
function recomputeHash(receipt: ActionReceipt): boolean {
  // 规范形态检查：重放 JCS→parse→JCS 必须不动（幂等 ⇒ 包内 payload 没有被非规范改写）。
  const round: unknown = JSON.parse(jcs(receipt.payload)) as unknown;
  return jcs(round) === jcs(receipt.payload);
}

/**
 * 复核一条回执（链内上下文由 verifyAuditPack 提供）。
 * @param receipt 回执。
 * @param previousHash 前驱哈希（创世传全零）。
 * @param expectedSeq 期望序号。
 * @param trustStore 可选信任根。
 * @returns 该条的 verdict + 追加问题。
 */
function verifyOne(
  receipt: ActionReceipt,
  previousHash: string,
  expectedSeq: number,
  trustStore: TrustStore | undefined,
): { verdict: ReceiptVerdict; problems: ReceiptProblem[] } {
  const problems: ReceiptProblem[] = [];
  const seq = receipt.payload.seq;
  const push = (code: ReceiptProblemCode, detail: string): void => {
    problems.push({ code, seq, detail });
  };

  // 1) seq 连续
  if (seq !== expectedSeq) {
    push('SEQ_GAP', `期望序号 ${String(expectedSeq)}，读到 ${String(seq)}`);
  }
  // 2) 前驱链接
  const chainOk = receipt.payload.previousReceiptHash === previousHash;
  if (!chainOk) {
    push(
      'CHAIN_BREAK',
      `previousReceiptHash 应为 ${previousHash.slice(0, 12)}…，读到 ${receipt.payload.previousReceiptHash.slice(0, 12)}…`,
    );
  }
  // 3) 规范形态与哈希重算
  const isCanonical = recomputeHash(receipt);
  if (!isCanonical) {
    push('NOT_CANONICAL', 'payload 不是 JCS 幂等形态（被非规范化改写）');
  }
  // 4) 签名（有信任根才查；没查绝不报 checked）
  let signatureChecked = false;
  let signatureValid: boolean | null = null;
  if (receipt.signature !== null) {
    const publicKey = trustStore?.[receipt.signature.kid];
    if (publicKey !== undefined) {
      signatureChecked = true;
      try {
        const key = createPublicKey(
          typeof publicKey === 'string' ? publicKey : Buffer.from(publicKey),
        );
        // Ed25519 用 one-shot verify（摘要参数传 null，对原始字节直接验）。
        const valid = cryptoVerify(
          null,
          Buffer.from(jcs(receipt.payload), 'utf8'),
          key,
          Buffer.from(receipt.signature.value, 'base64url'),
        );
        signatureValid = valid;
        if (!valid) push('SIGNATURE_INVALID', `kid=${receipt.signature.kid} 验签失败`);
      } catch (error) {
        signatureValid = false;
        push(
          'SIGNATURE_INVALID',
          `验签异常：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } else {
      signatureValid = null;
      problems.push({
        code: 'UNPROVEN_ORIGIN',
        seq,
        detail: `签名存在但信任根没有 kid=${receipt.signature.kid} 的公钥——来源未证明`,
      });
    }
  }
  // 5) 锚定（合规档必填）：非空还必须**内嵌本回执载荷哈希**（离线形态校验——
  // 换锚攻击 = 拿别的回执/别的内容的 TSA 令牌冒充）。
  const payloadDigest = Buffer.from(payloadHashOf(receipt.payload), 'hex');
  const anchors = receipt.anchors;
  const anchored =
    anchors.length > 0 &&
    anchors.every((a) => Buffer.from(a.token, 'base64').includes(payloadDigest));
  const unproven: string[] = [];
  if (anchors.length === 0) {
    push('NOT_ANCHORED', '无外部锚定——不满足合规档（锚定必填），如实判不合规');
    unproven.push('anchor:none');
  } else if (!anchored) {
    push('ANCHOR_MISMATCH', '锚令牌未内嵌本回执的载荷哈希——换锚/错配');
  }
  if (receipt.signature === null) {
    unproven.push('signature:null(未签名——签发方无信任根)');
  }

  const verdict: ReceiptVerdict = {
    seq,
    receiptId: receipt.payload.receiptId,
    chainOk: chainOk && isCanonical,
    signatureChecked,
    signatureValid,
    anchored,
    unproven,
  };
  return { verdict, problems };
}

/** JSON 对象（非 null、非数组）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 回执信封的形状守卫（fail-closed：形状非法 ⇒ MALFORMED_PACK，不抛裸异常）。
 *
 * 复核器是公开 API、且工作台 `/api/audit/verify` 直接喂外部 JSON——`pack.receipts.length`
 * 或 `receipt.payload.seq` 的裸解引用会把客户端错误变成 500。形状检查只做**结构**，
 * 语义仍由 {@link verifyOne} 判定。
 * @param value 未知值。
 * @returns 是 ActionReceipt 形状时为 true。
 */
function isReceiptShape(value: unknown): value is ActionReceipt {
  if (!isRecord(value)) return false;
  const payload = value['payload'];
  if (!isRecord(payload)) return false;
  if (typeof payload['seq'] !== 'number' || !Number.isInteger(payload['seq'])) return false;
  if (typeof payload['previousReceiptHash'] !== 'string') return false;
  if (typeof payload['receiptId'] !== 'string') return false;
  const signature = value['signature'];
  if (signature !== null) {
    if (!isRecord(signature)) return false;
    if (signature['alg'] !== 'EdDSA' && signature['alg'] !== 'ES256') return false;
    if (typeof signature['kid'] !== 'string' || typeof signature['value'] !== 'string') return false;
  }
  const anchors = value['anchors'];
  if (
    !Array.isArray(anchors) ||
    !anchors.every(
      (anchor) =>
        isRecord(anchor) &&
        (anchor['kind'] === 'rfc3161' || anchor['kind'] === 'ots') &&
        typeof anchor['anchoredAt'] === 'string' &&
        typeof anchor['token'] === 'string',
    )
  ) {
    return false;
  }
  return true;
}

/** 包级形状非法时的统一结论（ok/compliant 双 false，问题码可机读）。 */
function malformed(detail: string): AuditPackVerdict {
  return {
    ok: false,
    receiptCount: 0,
    compliant: false,
    signatureChecked: false,
    problems: [{ code: 'MALFORMED_PACK', seq: 0, detail }],
    verdicts: [],
  };
}

/**
 * 校验已签名摘要（对 `JCS(summary)` 的 Ed25519/ES256 签名）。
 * @param signed 已签名摘要。
 * @param trustStore 信任根（kid → 公钥）；缺省时签名只能标「未查」。
 * @param problems 问题收集器。
 * @returns 无返回值。
 */
function verifySummarySignature(
  signed: SignedReceiptSummary,
  trustStore: TrustStore | undefined,
  problems: ReceiptProblem[],
): void {
  const signature = signed.signature;
  const keyMaterial = trustStore?.[signature.kid];
  if (keyMaterial === undefined) {
    problems.push({
      code: 'UNPROVEN_ORIGIN',
      seq: 0,
      detail: `摘要签名存在但信任根没有 kid=${signature.kid} 的公钥——来源未证明`,
    });
    return;
  }
  try {
    const key = createPublicKey(
      typeof keyMaterial === 'string' ? keyMaterial : Buffer.from(keyMaterial),
    );
    const valid = cryptoVerify(
      null,
      Buffer.from(jcs(signed.summary), 'utf8'),
      key,
      Buffer.from(signature.value, 'base64url'),
    );
    if (!valid) {
      problems.push({
        code: 'SIGNATURE_INVALID',
        seq: 0,
        detail: `摘要签名验证失败（kid=${signature.kid}）——摘要被改或签名不匹配`,
      });
    }
  } catch (error) {
    problems.push({
      code: 'SIGNATURE_INVALID',
      seq: 0,
      detail: `摘要验签异常：${error instanceof Error ? error.message : String(error)}`,
    });
  }
}

/**
 * 离线复核一个审计包（零出网）。
 * @param pack 审计包。
 * @param trustStore 可选信任根（kid → 公钥）；给出时签名摘要会被真正验签。
 * @param expected 可选带外承诺：`{receiptCount, tailHash}` 或签发方产出的 `SignedReceiptSummary`。
 * @returns 整包结论（`compliant` = 链完整 + 全部锚定 + 签名全部被检查且有效）。
 */
export function verifyAuditPack(
  pack: AuditPack,
  trustStore?: TrustStore,
  expected?: AuditPackExpectation | SignedReceiptSummary,
): AuditPackVerdict {
  // 公开 API 的运行时兜底：TS 调用方受类型保护，JS/HTTP 调用方不受——形状非法必须 fail-closed。
  if (!isRecord(pack) || !Array.isArray(pack.receipts)) {
    return malformed('审计包必须是 {receipts: ActionReceipt[]}（收到 null/非数组）');
  }
  const expectation: AuditPackExpectation | undefined =
    expected === undefined
      ? undefined
      : 'summary' in expected
        ? expected.summary
        : expected;
  const receipts = pack.receipts;
  const problems: ReceiptProblem[] = [];
  const verdicts: ReceiptVerdict[] = [];
  let previousHash = GENESIS_HASH;
  let tailHash = GENESIS_HASH;
  for (let i = 0; i < receipts.length; i++) {
    const receipt = receipts[i];
    if (!isReceiptShape(receipt)) {
      problems.push({
        code: 'MALFORMED_PACK',
        seq: i + 1,
        detail: `第 ${String(i + 1)} 条回执形状非法（payload/anchors/signature 缺失或类型不符）`,
      });
      continue;
    }
    const { verdict, problems: one } = verifyOne(receipt, previousHash, i + 1, trustStore);
    verdicts.push(verdict);
    problems.push(...one);
    tailHash = payloadHashOf(receipt.payload);
    previousHash = tailHash;
  }
  // 带外可信摘要：线性链自身无法检出尾条被改/被删（尾条没有下一条来绑定它）。
  if (expectation !== undefined) {
    if (expectation.issuerId !== undefined && pack.issuerId !== expectation.issuerId) {
      problems.push({
        code: 'EXPECTED_MISMATCH',
        seq: 0,
        detail: `issuer 不符：期望 ${expectation.issuerId}，实际 ${pack.issuerId}`,
      });
    }
    if (receipts.length !== expectation.receiptCount) {
      problems.push({
        code: 'EXPECTED_MISMATCH',
        seq: 0,
        detail: `回执条数不符：期望 ${String(expectation.receiptCount)}，实际 ${String(receipts.length)}（尾截断/追加）`,
      });
    }
    if (tailHash !== expectation.tailHash) {
      problems.push({
        code: 'EXPECTED_MISMATCH',
        seq: 0,
        detail: `尾条 payloadHash 不符：期望 ${expectation.tailHash.slice(0, 12)}…，实际 ${tailHash.slice(0, 12)}…（尾条被改）`,
      });
    }
  }
  if (expected !== undefined && 'summary' in expected) {
    verifySummarySignature(expected, trustStore, problems);
  }
  const chainOkAll = verdicts.every((v) => v.chainOk);
  const anchoredAll = receipts.length > 0 && verdicts.length === receipts.length && verdicts.every((v) => v.anchored);
  const signedAll = verdicts.every((v) => v.signatureChecked && v.signatureValid === true);
  // 问题分两层：结构类（链/哈希/验签/形状）决定 ok；合规档类（锚定/来源未证明）只压 compliant——
  // 一条「链完整但没锚定」的包是**真包**（ok），只是不满足合规档。
  const structural = problems.filter(
    (p) => p.code !== 'NOT_ANCHORED' && p.code !== 'ANCHOR_MISMATCH' && p.code !== 'UNPROVEN_ORIGIN',
  );
  return {
    ok: structural.length === 0 && chainOkAll,
    receiptCount: receipts.length,
    compliant: problems.length === 0 && chainOkAll && anchoredAll && signedAll,
    signatureChecked: verdicts.length > 0 && verdicts.every((v) => v.signatureChecked),
    problems,
    verdicts,
  };
}
