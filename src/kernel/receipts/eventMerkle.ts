/**
 * 会话事件 Merkle 树（M14）：执行证书的完整性底座。
 *
 * 设计口径（为什么不是 Bitcoin 式「复制末项」）：
 *  - 叶子与内部节点**域分离**：`leaf = SHA256(0x00 ‖ JCS(event))`，
 *    `node = SHA256(0x01 ‖ left ‖ right)`；防止把内部节点当叶子重放；
 *  - 奇数节点**直接上提**（RFC 6962 风格），不复制末项：复制会让不同事件数
 *    产生同一根（CVE-2012-2459 同类歧义），上提 + 证书里的 `eventCount` 双重绑定；
 *  - 事件在哈希前经 **JCS 规范化**：键序不影响根，内容相同则根相同；
 *  - 空流有固定根（`SHA256(0x00)`），证书用 `eventCount: 0` 区分。
 *
 * 这不是「内容为真」的证明，只证明：这些事件、这个顺序、这个条数属于该根。
 * 内容真实性由回执签名/审批/外部锚定承担（见 RECEIPTS.md）。
 */
import { createHash } from 'node:crypto';

import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import type { MerkleInclusionProof } from '../../contracts/ports/receipts/executionCertificate.ts';
import { Jcs } from './jcs.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 事件 Merkle 树（纯静态领域类：建树/证明/验证的全仓唯一实现）。 */
export class EventMerkle {
  private constructor() {}

  /** 空事件流的固定根。 */
  public static readonly EMPTY_ROOT: string = createHash('sha256').update(Buffer.from([0])).digest('hex');

  /** 规范化事件的哈希输入（只取协议字段，未知字段不参与——避免序列化层噪声影响根）。 */
  private static canonicalEvent(event: SessionEvent): string {
    return Jcs.serialize({
      id: event.id,
      type: event.type,
      sessionId: event.sessionId,
      timestamp: event.timestamp,
      ...(event.seq !== undefined ? { seq: event.seq } : {}),
      payload: event.payload,
    });
  }

  /** 叶子哈希（hex）。 */
  public static leafHash(event: SessionEvent): string {
    return createHash('sha256')
      .update(Buffer.from([0]))
      .update(Buffer.from(EventMerkle.canonicalEvent(event), 'utf8'))
      .digest('hex');
  }

  /** 内部节点哈希（hex）。 */
  private static nodeHash(leftHex: string, rightHex: string): string {
    return createHash('sha256')
      .update(Buffer.from([1]))
      .update(Buffer.from(leftHex, 'hex'))
      .update(Buffer.from(rightHex, 'hex'))
      .digest('hex');
  }

  /** 由叶子哈希计算根（奇数上提）。 */
  public static rootOf(leaves: readonly string[]): string {
    if (leaves.length === 0) return EventMerkle.EMPTY_ROOT;
    let level = [...leaves];
    while (level.length > 1) {
      const next: string[] = [];
      for (let index = 0; index < level.length; index += 2) {
        const left = level[index]!;
        const right = level[index + 1];
        // 奇数节点直接上提（不复制末项）。
        next.push(right === undefined ? left : EventMerkle.nodeHash(left, right));
      }
      level = next;
    }
    return level[0]!;
  }

  /** 计算事件流的根与叶子。 */
  public static build(events: readonly SessionEvent[]): {
    readonly root: string;
    readonly leaves: readonly string[];
  } {
    const leaves = events.map((event) => EventMerkle.leafHash(event));
    return { root: EventMerkle.rootOf(leaves), leaves };
  }

  /**
   * 生成单条事件的包含证明。
   * @param events 完整事件流。
   * @param index 事件下标（0 起）。
   * @returns 包含证明；下标越界抛 RangeError。
   */
  public static proveEvent(events: readonly SessionEvent[], index: number): MerkleInclusionProof {
    if (!Number.isInteger(index) || index < 0 || index >= events.length) {
      throw new RangeError(KernelTexts.get('eventMerkle.proveEvent.error.1', { arg0: String(index), arg1: String(events.length) }));
    }
    const leaves = events.map((event) => EventMerkle.leafHash(event));
    return EventMerkle.proveLeaf(leaves, index);
  }

  /**
   * 由叶子数组生成包含证明（供证书/测试复用）。
   * @param leaves 叶子哈希。
   * @param index 叶子下标。
   * @returns 包含证明。
   */
  public static proveLeaf(leaves: readonly string[], index: number): MerkleInclusionProof {
    if (!Number.isInteger(index) || index < 0 || index >= leaves.length) {
      throw new RangeError(KernelTexts.get('eventMerkle.proveLeaf.error.1', { arg0: String(index), arg1: String(leaves.length) }));
    }
    const siblings: string[] = [];
    let level = [...leaves];
    let cursor = index;
    while (level.length > 1) {
      const sibling = cursor % 2 === 0 ? level[cursor + 1] : level[cursor - 1];
      if (sibling !== undefined) siblings.push(sibling);
      const next: string[] = [];
      for (let at = 0; at < level.length; at += 2) {
        const left = level[at]!;
        const right = level[at + 1];
        next.push(right === undefined ? left : EventMerkle.nodeHash(left, right));
      }
      level = next;
      cursor = Math.floor(cursor / 2);
    }
    return { index, eventCount: leaves.length, siblings, root: level[0] ?? EventMerkle.EMPTY_ROOT };
  }

  /**
   * 校验包含证明：从叶子哈希按兄弟列表重算根。
   * @param leafHash 叶子哈希（hex）。
   * @param proof 包含证明。
   * @returns 根与证明一致时为 true。
   */
  public static verifyInclusion(leafHash: string, proof: MerkleInclusionProof): boolean {
    if (!Number.isInteger(proof.index) || proof.index < 0 || proof.index >= proof.eventCount) {
      return false;
    }
    if (proof.eventCount === 0) return false;
    let hash = leafHash;
    let index = proof.index;
    let count = proof.eventCount;
    let siblingAt = 0;
    while (count > 1) {
      const hasSibling = index % 2 === 1 || index + 1 < count;
      if (hasSibling) {
        const sibling = proof.siblings[siblingAt];
        if (sibling === undefined || !/^[0-9a-f]{64}$/u.test(sibling)) return false;
        siblingAt += 1;
        hash = index % 2 === 0 ? EventMerkle.nodeHash(hash, sibling) : EventMerkle.nodeHash(sibling, hash);
      }
      index = Math.floor(index / 2);
      count = Math.ceil(count / 2);
    }
    return siblingAt === proof.siblings.length && hash === proof.root;
  }
}
