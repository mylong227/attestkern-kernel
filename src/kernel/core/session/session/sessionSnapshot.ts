
/** 会话快照（观测/测试出口；不含可变引用）。 */
export interface SessionSnapshot {
  readonly id: string;
  readonly turns: number;
  readonly createdAt: number;
  readonly lastUsedAt: number;
  readonly closed: boolean;
  readonly running: boolean;
}
