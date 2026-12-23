/**
 * 验证失败**签名台账**（U2-2 VRR-Stop，2026-10-30）。
 *
 * ## 为什么
 *
 * 完成闸门在验证失败时把摘要回灌并「再给一步」——这条 verify-repair 回环的隐含假设是
 * 「再修一轮会有边际增益」。但验证器与修复器都有噪声（arXiv:2607.17641）：**同一失败签名**
 * 连续重复出现时，继续注入「再修」大概率在原地打转，甚至破坏本来正确的产物。
 * 本类把「失败签名是否与上次相同」变成可判定的状态，供 `TurnRunner` 执行停止规则：
 * 同签名 ⇒ 停止注入、如实记 `failed`；不同签名 ⇒ 允许下一轮。
 *
 * ## 口径
 *
 * 签名 = 摘要文本的**保守归一化**（小写 + 空白折叠）。刻意不做激进清洗（去数字/去行号）：
 * 误判「不同失败为相同」会提前止损（假阴性风险），误判「相同失败为不同」只是维持现状
 * （多回灌一次）——两害相权，保守归一化是安全侧。
 *
 * ## 生命周期
 *
 * 生产装配由 SessionScopedState 持有，随会话关闭或淘汰而释放。直接构造执行器时也可以
 * 显式传入跨回合复用的台账，以 sessionId 为键，最多保留 512 个会话最近一次失败的签名。
 */
export class TurnFailureLedger {
  /** 有界上限：超过即淘汰最早写入的会话（长驻服务防泄漏）。 */
  private static readonly MAX_SESSIONS = 512;

  /** 会话 → 最近一次失败签名（插入序淘汰最旧，防长驻服务泄漏）。 */
  private readonly last = new Map<string, string>();

  /**
   * 从失败摘要提取签名（小写 + 空白折叠；保守归一化，见类注释）。
   * @param digest 闸门返回的失败摘要。
   * @returns 归一化签名（空摘要返回空串——空串不参与比对，见调用方）。
   */
  public signatureOf(digest: string): string {
    return digest.replace(/\s+/gu, ' ').trim().toLowerCase();
  }

  /**
   * 该会话上一次失败签名是否与本签名相同。
   * @param sessionId 会话 id。
   * @param signature 归一化签名。
   * @returns 相同返回 true（从未记录过返回 false）。
   */
  public sameAsLast(sessionId: string, signature: string): boolean {
    return this.last.get(sessionId) === signature;
  }

  /**
   * 记录本会话最近一次失败签名（有界：超限淘汰最早写入的会话）。
   * @param sessionId 会话 id。
   * @param signature 归一化签名。
   * @returns 无返回值。
   */
  public record(sessionId: string, signature: string): void {
    this.last.delete(sessionId);
    this.last.set(sessionId, signature);
    if (this.last.size > TurnFailureLedger.MAX_SESSIONS) {
      const oldest = this.last.keys().next();
      if (!oldest.done) {
        this.last.delete(oldest.value);
      }
    }
  }

  /**
   * 清除本会话的失败签名（2026-11-12 审计 P1：闸门放行 ⇒ 打转链条已断）。
   *
   * 「连续重复失败」判据要求两次失败**相邻**：中间隔了一次闸门放行（verification 通过）
   * 就不是原地打转。旧实现从不清除，任意两次同签名失败（哪怕隔了 N 次成功回合）都会
   * 误触发 VRR-Stop，把本该给的修复重试砍掉。
   *
   * **调用方契约**（2026-12-12 CR R4/p13-3）：只在**本次确实问了闸门且放行**时调用。
   * 二次宣告完成（`claim.gated`）没有核验，不能把「没摘要」当成「验证通过」——
   * 否则跨回合的同签名 VRR-Stop 会被这条 clear 悄悄擦掉。
   * @param sessionId 会话 id。
   * @returns 无返回值。
   */
  public clear(sessionId: string): void {
    this.last.delete(sessionId);
  }
}
