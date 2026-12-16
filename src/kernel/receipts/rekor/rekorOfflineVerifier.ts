/**
 * 真实 Rekor v1 只读条目的离线复核（P0-A 验收判据第 2 条）。
 *
 * ## 验证什么（四层，任一失败即 fail-closed）
 *
 * 1. **叶哈希**：`leaf = SHA256(0x00 ‖ body_bytes)`；条目 uuid 由
 *    `treeID(8 字节大端) ‖ leaf(32 字节)` 组成，重算的 leaf 必须是 uuid 的低 32 字节。
 * 2. **包含证明（RFC 6962）**：按 `hashes` + `logIndex` + `treeSize` 自底向上重算根，
 *    必须等于 `rootHash`；节点哈希为 `SHA256(0x01 ‖ left ‖ right)`，域分离防重放。
 * 3. **校验点（signed note）**：头部三行 `origin / treeSize / root(base64)`；
 *    root 必须等于包含证明根、treeSize 必须一致；签名为「4 字节时间戳 + DER ECDSA」，
 *    对头部三行加换行用日志公钥验签。
 * 4. **SET（signed entry timestamp）**：对规范化 JSON
 *    `{body, integratedTime, logID, logIndex}` 的字节用同一日志公钥验 ECDSA-SHA256。
 *
 * ## 诚实边界
 *
 * - 这是**只读条目的格式与密码学复核**：证明该条目在 Rekor 日志中、日志为它签过名；
 *   不证明 entry body 声明的内容（如被签名 artifact）为真——那是上层证据的责任。
 * - 公钥由调用方注入（信任根），本类不内置任何固定公钥，避免"自证可信"。
 * - 完全离线：只吃本地取回的条目 JSON + PEM，零出网（网络取回属调用方/CLI）。
 *
 * 约定来源：对 `rekor.sigstore.dev` 真实条目 logIndex=100000 逐层实测确认
 * （叶=uuid 低 32 字节 / 根=checkpoint 第三行 base64 / SET 验 canonical JSON / 
 * checkpoint 验前三行+换行，DER 起点偏移 4）。
 */
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';

import type { RekorEntry } from '../../../contracts/ports/receipts/rekor/rekorEntry.ts';
import type { RekorProblemCode } from '../../../contracts/ports/receipts/rekor/rekorProblemCode.ts';
import type { RekorVerdict } from '../../../contracts/ports/receipts/rekor/rekorVerdict.ts';

/** 纯静态领域类：真实 Rekor 条目离线复核的唯一实现。 */
export class RekorOfflineVerifier {
  /* v8 ignore next */
  private constructor() {}

  /** 空结果便捷构造（内部短路用）。 */
  private static fail(code: RekorProblemCode, reason: string): RekorVerdict {
    return { valid: false, code, reason };
  }

  /** SHA-256 累加器。 */
  private static hash(parts: readonly Uint8Array[]): Uint8Array {
    const hash = createHash('sha256');
    for (const part of parts) hash.update(part);
    return hash.digest();
  }

  /** 固定长度小写 hex 校验。 */
  private static isHex(value: string, bytes: number): boolean {
    return new RegExp(`^[0-9a-f]{${String(bytes * 2)}}$`, 'u').test(value);
  }

  /**
   * 解析校验点文本（Rekor signed note）。
   * 返回 `{ origin, treeSize, rootHex, signedBytes, signatureDer }`。
   */
  private static parseCheckpoint(checkpoint: string):
    | { readonly origin: string; readonly treeSize: number; readonly rootHex: string; readonly signedBytes: Uint8Array; readonly signatureDer: Uint8Array }
    | undefined {
    const lines = checkpoint.split('\n');
    // 形状：origin / treeSize / root(base64) / 空行 / "— <name> <sig>" / [尾部空行]
    if (lines.length < 5) return undefined;
    const [origin, sizeLine, rootLine, blank, sigLine] = lines as [string, string, string, string, string];
    if (origin === '' || blank !== '' || !sigLine.startsWith('— ')) return undefined;
    if (!/^\d+$/u.test(sizeLine)) return undefined;
    const treeSize = Number(sizeLine);
    if (!Number.isSafeInteger(treeSize) || treeSize < 1) return undefined;
    const rootBytes = Buffer.from(rootLine, 'base64');
    if (rootBytes.length !== 32 || rootBytes.toString('base64') !== rootLine) return undefined;
    const sigParts = sigLine.slice(2).split(/\s+/u);
    if (sigParts.length !== 2 || sigParts[0] === '') return undefined;
    const sigBytes = Buffer.from(sigParts[1]!, 'base64');
    // 前 4 字节是时间戳，随后是 ASN.1 DER ECDSA 签名（0x30 SEQUENCE）。
    if (sigBytes.length < 8 || sigBytes[4] !== 0x30) return undefined;
    const signatureDer = sigBytes.subarray(4);
    const signedBytes = Buffer.from(`${origin}\n${sizeLine}\n${rootLine}\n`, 'utf8');
    return { origin, treeSize, rootHex: rootBytes.toString('hex'), signedBytes, signatureDer };
  }

  /**
   * RFC 6962 包含证明根重算。返回根 hex 或 undefined（形状非法）。
   */
  private static recoverRoot(leaf: Uint8Array, index: number, treeSize: number, siblings: readonly string[]): string | undefined {
    if (!Number.isSafeInteger(index) || index < 0 || index >= treeSize) return undefined;
    if (!Number.isSafeInteger(treeSize) || treeSize < 1) return undefined;
    const hashes: Uint8Array[] = [];
    for (const sibling of siblings) {
      if (!RekorOfflineVerifier.isHex(sibling, 32)) return undefined;
      hashes.push(Buffer.from(sibling, 'hex'));
    }
    let fn = index;
    let sn = treeSize - 1;
    let running = leaf;
    let at = 0;
    for (const sibling of hashes) {
      if (fn % 2 === 1 || fn === sn) {
        running = RekorOfflineVerifier.hash([Buffer.from([1]), sibling, running]);
        while (fn % 2 === 0 && fn !== 0) {
          fn = Math.floor(fn / 2);
          sn = Math.floor(sn / 2);
        }
      } else {
        running = RekorOfflineVerifier.hash([Buffer.from([1]), running, sibling]);
      }
      fn = Math.floor(fn / 2);
      sn = Math.floor(sn / 2);
      at += 1;
    }
    if (at !== hashes.length) return undefined;
    return Buffer.from(running).toString('hex');
  }

  /**
   * 离线复核一条真实 Rekor 条目。
   * @param uuid 条目 key（`treeID(8 字节大端) ‖ leaf(32 字节)`，共 80 位小写 hex）
   * @param entry 条目字段（见 {@link RekorEntry}）
   * @param publicKeyPem 日志公钥（SPKI PEM，由可信来源注入）
   */
  public static verify(uuid: string, entry: RekorEntry, publicKeyPem: string): RekorVerdict {
    // 0. 形状守卫
    if (!RekorOfflineVerifier.isHex(uuid, 40)) {
      return RekorOfflineVerifier.fail('shape-invalid', '条目 uuid 非 80 位小写 hex');
    }
    if (typeof entry?.body !== 'string' || entry.body === '') {
      return RekorOfflineVerifier.fail('shape-invalid', 'entry.body 缺失');
    }
    const bodyBytes = Buffer.from(entry.body, 'base64');
    if (bodyBytes.length === 0 || bodyBytes.toString('base64') !== entry.body) {
      return RekorOfflineVerifier.fail('shape-invalid', 'entry.body 非规范 base64');
    }
    const verification = entry.verification;
    if (verification === undefined || typeof verification.signedEntryTimestamp !== 'string') {
      return RekorOfflineVerifier.fail('shape-invalid', 'verification 形状非法');
    }
    const proof = verification.inclusionProof;
    if (proof === undefined || !Array.isArray(proof.hashes) || typeof proof.checkpoint !== 'string') {
      return RekorOfflineVerifier.fail('shape-invalid', 'inclusionProof 形状非法');
    }
    if (!Number.isSafeInteger(entry.logIndex) || entry.logIndex < 0 || !Number.isSafeInteger(entry.integratedTime)) {
      return RekorOfflineVerifier.fail('shape-invalid', 'logIndex/integratedTime 非法');
    }
    if (!RekorOfflineVerifier.isHex(entry.logID, 32)) {
      return RekorOfflineVerifier.fail('shape-invalid', 'logID 非 64 位小写 hex');
    }
    if (!RekorOfflineVerifier.isHex(proof.rootHash, 32)) {
      return RekorOfflineVerifier.fail('shape-invalid', 'rootHash 非 64 位小写 hex');
    }
    if (!Number.isSafeInteger(proof.treeSize) || proof.treeSize < 1) {
      return RekorOfflineVerifier.fail('shape-invalid', 'treeSize 非法');
    }
    if (proof.logIndex !== entry.logIndex) {
      return RekorOfflineVerifier.fail('shape-invalid', '证明 logIndex 与条目不一致');
    }

    // 1. 叶哈希与 uuid 绑定
    const leaf = RekorOfflineVerifier.hash([Buffer.from([0]), bodyBytes]);
    const leafHex = Buffer.from(leaf).toString('hex');
    if (uuid.slice(-64) !== leafHex) {
      return RekorOfflineVerifier.fail('leaf-mismatch', '重算叶哈希与 uuid 低 32 字节不一致');
    }

    // 2. 包含证明根重算
    const recoveredRoot = RekorOfflineVerifier.recoverRoot(
      leaf, proof.logIndex, proof.treeSize, proof.hashes,
    );
    if (recoveredRoot === undefined) {
      return RekorOfflineVerifier.fail('shape-invalid', '包含证明哈希链形状非法');
    }
    if (recoveredRoot !== proof.rootHash) {
      return RekorOfflineVerifier.fail('proof-root-mismatch', '重算根与 rootHash 不一致');
    }

    // 3. 校验点绑定（root / treeSize / 签名）
    const checkpoint = RekorOfflineVerifier.parseCheckpoint(proof.checkpoint);
    if (checkpoint === undefined) {
      return RekorOfflineVerifier.fail('shape-invalid', 'checkpoint 形状非法');
    }
    if (checkpoint.rootHex !== proof.rootHash || checkpoint.treeSize !== proof.treeSize) {
      return RekorOfflineVerifier.fail('checkpoint-mismatch', '校验点 root/treeSize 与包含证明不一致');
    }
    // treeID 取自 origin 尾部十进制串，须与 uuid 高 8 字节一致。
    const treeIdMatch = /- (-?\d+)$/u.exec(checkpoint.origin);
    if (treeIdMatch === null || BigInt(treeIdMatch[1]!) < 0n) {
      return RekorOfflineVerifier.fail('shape-invalid', 'checkpoint origin 缺 treeID');
    }
    const treeIdHex = BigInt(treeIdMatch[1]!).toString(16).padStart(16, '0');
    if (uuid.slice(0, 16) !== treeIdHex) {
      return RekorOfflineVerifier.fail('checkpoint-mismatch', 'checkpoint treeID 与 uuid 高 8 字节不一致');
    }

    // 4. 公钥解析（信任根由调用方提供，失败即拒绝）
    let publicKey;
    try {
      publicKey = createPublicKey(publicKeyPem);
    } catch {
      return RekorOfflineVerifier.fail('key-invalid', '日志公钥非合法 PEM/SPKI');
    }

    // 5. 校验点签名（4 字节时间戳 + DER ECDSA，验前三行+换行）
    let checkpointOk = false;
    try {
      checkpointOk = verifySignature(null, checkpoint.signedBytes, publicKey, checkpoint.signatureDer);
    } catch {
      checkpointOk = false;
    }
    if (!checkpointOk) {
      return RekorOfflineVerifier.fail('checkpoint-signature-invalid', '校验点签名验证失败');
    }

    // 6. SET 签名（canonical JSON 字节；字段顺序固定）
    const canonical = JSON.stringify({
      body: entry.body,
      integratedTime: entry.integratedTime,
      logID: entry.logID,
      logIndex: entry.logIndex,
    });
    let setOk = false;
    try {
      setOk = verifySignature('sha256', Buffer.from(canonical, 'utf8'), publicKey, Buffer.from(verification.signedEntryTimestamp, 'base64'));
    } catch {
      setOk = false;
    }
    if (!setOk) {
      return RekorOfflineVerifier.fail('set-signature-invalid', 'SET 签名验证失败');
    }

    return { valid: true, leafHash: leafHex, recoveredRoot, treeSize: proof.treeSize };
  }
}
