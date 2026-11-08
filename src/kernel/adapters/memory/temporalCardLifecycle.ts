import type { TemporalFactCard } from './temporalFactCard.ts';

/**
 * 同 `s+p+o` 的重复卡组（至少两条；组内顺序即 ingest 序）。
 *
 * 用非空元组表达「重复组」不变量，调用方无需再对 `group[0]` 做空值兜底。
 */
export type TemporalDuplicateGroup = readonly [
  TemporalFactCard,
  TemporalFactCard,
  ...TemporalFactCard[],
];

/**
 * 事实卡生命周期策略：判定卡在某一时刻是否有效，并裁决同三元组重复组内应保留的卡。
 *
 * 无状态纯策略：同一输入恒得同一输出，不读写图索引，便于独立复用与复核。
 */
export class TemporalCardLifecycle {
  /**
   * 判断卡在 `nowMs` 是否有效（`validTo` 与 `expiresAt` 均采用「到点即失效」的 `<=` 口径）。
   * @param card 事实卡。
   * @param nowMs 当前时刻（毫秒）。
   * @returns 仍有效返回 true。
   */
  public isActive(card: TemporalFactCard, nowMs: number): boolean {
    if (card.validTo !== undefined && card.validTo <= nowMs) {
      return false;
    }
    if (card.expiresAt !== undefined && card.expiresAt <= nowMs) {
      return false;
    }
    return true;
  }

  /**
   * 把卡按 `s+p+o` 分组，只返回存在重复（≥2 条）的组（含已关闭的历史重复边）。
   * @param byFact 事实卡索引。
   * @returns 重复组列表（组内按 ingest 序；每组至少两条）。
   */
  public duplicateGroups(
    byFact: ReadonlyMap<string, TemporalFactCard>,
  ): readonly TemporalDuplicateGroup[] {
    const groups = new Map<string, TemporalFactCard[]>();
    for (const card of byFact.values()) {
      const key = `${card.subject}\u0000${card.predicate}\u0000${card.object}`;
      const group = groups.get(key);
      if (group === undefined) {
        groups.set(key, [card]);
      } else {
        group.push(card);
      }
    }
    const duplicates: TemporalDuplicateGroup[] = [];
    for (const group of groups.values()) {
      const [first, second, ...rest] = group;
      if (first !== undefined && second !== undefined) {
        duplicates.push([first, second, ...rest]);
      }
    }
    return duplicates;
  }

  /**
   * 组内保留卡的裁决：优先活跃卡（避免「较新但已过期」的卡把仍有效的旧卡挤掉），
   * 活跃态相同时取 `validFrom` 最大者；同刻取**后** ingest 者（组内顺序即 ingest 序）。
   * @param group 同 s+p+o 的重复卡组（≥2 条）。
   * @param nowMs 当前时刻（毫秒）。
   * @returns 应保留的卡。
   */
  public newestOf(group: TemporalDuplicateGroup, nowMs: number): TemporalFactCard {
    let kept: TemporalFactCard = group[0];
    for (const card of group) {
      const cardActive = this.isActive(card, nowMs);
      const keptActive = this.isActive(kept, nowMs);
      if (cardActive !== keptActive) {
        if (cardActive) {
          kept = card;
        }
        continue;
      }
      if (card.validFrom >= kept.validFrom) {
        kept = card;
      }
    }
    return kept;
  }
}
