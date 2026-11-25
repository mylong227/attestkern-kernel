
/** 一条待强化事实的记账（召回命中后由存储层转成补丁写回）。 */
export interface Reinforcement {
  /** 事实 id。 */
  readonly id: string;
  /** 召回时的保留率 R ∈ (0,1]（强化增益的依据）。 */
  readonly retention: number;
}
