import type { FdrAdjustment } from '../../../contracts/ports/eval/fdrAdjustment.ts';

/**
 * Benjamini–Hochberg FDR 校正（纯函数，确定性）。
 *
 * 多任务/多类别同时检验时控制假发现率：按 p 升序做 `q_i = min_{j>=i}(p_j * m / j)`，
 * 再从后往前取累计最小值保证单调。非法 p（非 [0,1]）fail-closed 为 1。
 */
export class BenjaminiHochberg {
  /**
   * @param pValues 原始 p 值序列。
   * @returns 与输入同序的 q 值。
   */
  public static adjust(pValues: readonly number[]): FdrAdjustment {
    const m = pValues.length;
    if (m === 0) return { m: 0, qValues: [] };
    const sanitized = pValues.map((value) => BenjaminiHochberg.sanitize(value));
    const order = sanitized.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value);
    // 预填 1：索引全覆盖时每个槽必被赋值，预填值只是消除 possibly-undefined，不参与结果。
    const qByRank = new Array<number>(m).fill(1);
    let runningMin = 1;
    for (let rank = m; rank >= 1; rank -= 1) {
      const item = order[rank - 1] as { value: number; index: number };
      const q = (item.value * m) / rank;
      runningMin = Math.min(runningMin, q, 1);
      qByRank[item.index] = runningMin;
    }
    return { m, qValues: qByRank };
  }

  /** 非法 p 值归 1（最保守）。 */
  private static sanitize(value: number): number {
    if (!Number.isFinite(value) || value < 0 || value > 1) return 1;
    return Math.min(1, Math.max(0, value));
  }
}
