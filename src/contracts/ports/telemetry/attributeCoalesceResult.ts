/** 字段归并结果：值、来源、是否冲突（两键并存且值不同）。 */
export interface AttributeCoalesceResult {
  /** 归并后的值；两键均缺失/为空时为 undefined。 */
  readonly value: string | undefined;
  /** 取值来源：primary / legacy / none。 */
  readonly source: 'primary' | 'legacy' | 'none';
  /** 新旧键同时存在且值不同（供告警；一律取 primary，不求和）。 */
  readonly conflict: boolean;
}
