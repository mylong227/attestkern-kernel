import { createHash } from 'node:crypto';

/**
 * 有界 effectId 成员过滤（Bloom filter）。
 *
 * 只允许「可能已见」的假阳性并交给磁盘精确复核，不允许假阴性；因此内存淘汰后
 * 旧 effectId 的重复 intent 仍能被发现，同时新 effectId 的常态写入无需线性扫描日志。
 */
export class EffectIdFilter {
  private static readonly BIT_COUNT = 1 << 20;
  private static readonly BYTE_COUNT = EffectIdFilter.BIT_COUNT >>> 3;
  private readonly bits = new Uint8Array(EffectIdFilter.BYTE_COUNT);

  /**
   * 记录一个 effectId 已进入日志。
   * @param effectId 效果 ID。
   */
  public add(effectId: string): void {
    for (const position of EffectIdFilter.positionsOf(effectId)) this.setBit(position);
  }

  /**
   * 判断 effectId 是否可能已进入日志（false 必未见过，true 需精确复核）。
   * @param effectId 效果 ID。
   * @returns 是否可能已存在。
   */
  public mayContain(effectId: string): boolean {
    return EffectIdFilter.positionsOf(effectId).every((position) => this.hasBit(position));
  }

  private setBit(position: number): void {
    const byte = position >>> 3;
    this.bits[byte] = (this.bits[byte] ?? 0) | (1 << (position & 7));
  }

  private hasBit(position: number): boolean {
    return ((this.bits[position >>> 3] ?? 0) & (1 << (position & 7))) !== 0;
  }

  private static positionsOf(effectId: string): readonly [number, number, number] {
    const digest = createHash('sha256').update(effectId, 'utf8').digest();
    return [
      digest.readUInt32BE(0) % EffectIdFilter.BIT_COUNT,
      digest.readUInt32BE(4) % EffectIdFilter.BIT_COUNT,
      digest.readUInt32BE(8) % EffectIdFilter.BIT_COUNT,
    ];
  }
}
