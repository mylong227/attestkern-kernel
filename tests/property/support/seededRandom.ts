/**
 * 属性测试用的确定性伪随机数（mulberry32）。
 *
 * 为什么不用 Math.random：属性测试的失败必须**可复现**——同一 seed + case 序号必须重放出
 * 同一输入；`Math.random` 让反例不可重放，等于不可证伪。纯整数运算、零依赖。
 */
export class SeededRandom {
  /** 32 位内部状态。 */
  private state: number;

  /**
   * @param seed 初始种子（任意整数；按 32 位无符号归一）。
   */
  public constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /**
   * 下一个 32 位无符号整数。
   * @returns [0, 2^32) 的整数。
   */
  public nextUint(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let value = this.state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return (value ^ (value >>> 14)) >>> 0;
  }

  /**
   * 区间整数。
   * @param minInclusive 下界（含）。
   * @param maxExclusive 上界（不含；必须大于下界）。
   * @returns 随机整数。
   */
  public int(minInclusive: number, maxExclusive: number): number {
    const span = Math.max(1, maxExclusive - minInclusive);
    return minInclusive + (this.nextUint() % span);
  }

  /**
   * 从数组随机取一个元素（空数组抛错，避免静默 undefined）。
   * @param items 候选数组。
   * @returns 元素。
   */
  public pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new Error('SeededRandom.pick 不接受空数组');
    return items[this.int(0, items.length)] as T;
  }

  /**
   * 随机布尔。
   * @returns true/false。
   */
  public bool(): boolean {
    return (this.nextUint() & 1) === 1;
  }
}
