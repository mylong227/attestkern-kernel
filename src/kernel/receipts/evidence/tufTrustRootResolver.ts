import { createHash } from 'node:crypto';
import type { TufTrustRoot } from '../../../contracts/ports/receipts/tufTrustRoot.ts';
import { Shape } from '../../../foundation/shape/shape.ts';

/**
 * TUF 信任根解析器：把宿主从 Sigstore TUF 仓库取回的 trusted_root 元数据，
 * 校验为可钉住的信任根快照，供 bundle 验证器替换硬编码 pin。
 *
 * 校验（全部 fail-closed）：形状合法 / 签名数达阈值 / 版本单调不回滚 / 当前时刻在有效期内。
 * 内核零网络——取数与 TUF 根签名验签由宿主注入，这里只做"取回后的确定性复核"。
 */
export class TufTrustRootResolver {
  private static readonly HASH = Shape.matching(/^[a-f0-9]{64}$/u);
  private static readonly SNAPSHOT = Shape.objectOf({
    digest: TufTrustRootResolver.HASH,
    version: Shape.isNonNegativeInt,
    validFromMs: Shape.isInteger,
    expiresAtMs: Shape.isInteger,
    validSignatures: Shape.isNonNegativeInt,
    threshold: Shape.isNonNegativeInt,
  });

  private constructor() {}

  /**
   * 解析并校验一个 TUF 信任根快照。
   * @param snapshot 宿主注入的信任根（不可信输入）。
   * @param nowMs 当前时刻（Unix ms），用于新鲜度判定。
   * @param minimumVersion 已知最低版本（防回滚；缺省 1）。
   * @returns 校验后的信任根；任一门禁不过返回 null。
   */
  public static resolve(
    snapshot: unknown,
    nowMs: number,
    minimumVersion = 1,
  ): TufTrustRoot | null {
    if (!Shape.isObject(snapshot) || !TufTrustRootResolver.SNAPSHOT(snapshot)) return null;
    if (snapshot.threshold < 1 || snapshot.validSignatures < snapshot.threshold) return null;
    if (snapshot.version < minimumVersion) return null;
    if (!Number.isFinite(nowMs) || nowMs < snapshot.validFromMs || nowMs >= snapshot.expiresAtMs) return null;
    return snapshot;
  }

  /** 从规范化根字节算 digest（宿主食入，确保 pin 与字节一致；防"声明摘要"与内容不符）。 */
  public static digestOf(canonicalBytes: Uint8Array): string {
    return createHash('sha256').update(canonicalBytes).digest('hex');
  }

  /**
   * 轮换判定：新根能替换旧根当且仅当版本更高且签名达阈值。
   * 用于"信任根走 TUF 不能硬编码"的滚动更新门禁。
   */
  public static canRotate(current: TufTrustRoot, candidate: TufTrustRoot): boolean {
    return candidate.version > current.version &&
      candidate.threshold >= 1 &&
      candidate.validSignatures >= candidate.threshold;
  }
}
