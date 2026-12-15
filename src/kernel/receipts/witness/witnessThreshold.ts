/**
 * 见证法定人数的安全阈值（transparent-log witness 文献结论）。
 *
 * 要容忍 f 个不诚实见证者，须满足 `2k − n > f`（k=法定人数，n=见证者总数）。
 * 不满足时即便 quorum 达成，也不得把回执升级为 `witnessed` 档——防日志分叉/合谋。
 */
export class WitnessThreshold {
  /**
   * 判定给定 (n,k) 是否容忍 f 个不诚实见证。
   * @param total 见证者总数 n。
   * @param quorum 法定人数 k。
   * @param faulty 要容忍的不诚实见证数 f。
   * @returns 满足 2k−n>f 时为 true。
   */
  public static tolerates(total: number, quorum: number, faulty: number): boolean {
    if (!WitnessThreshold.valid(total, quorum, faulty)) return false;
    return 2 * quorum - total > faulty;
  }

  /** 在给定容错目标下，达到 witnessed 档所需的最小 k。 */
  public static minimumQuorum(total: number, faulty: number): number {
    if (!Number.isInteger(total) || total < 1 || !Number.isInteger(faulty) || faulty < 0) return total + 1;
    return Math.floor((total + faulty) / 2) + 1;
  }

  /** 参数合法性：n>=1、1<=k<=n、f>=0 且 f<n。 */
  private static valid(total: number, quorum: number, faulty: number): boolean {
    return (
      Number.isInteger(total) && total >= 1 &&
      Number.isInteger(quorum) && quorum >= 1 && quorum <= total &&
      Number.isInteger(faulty) && faulty >= 0 && faulty < total
    );
  }
}
