
/** 有向带权邻接表：adj[i] = [[邻居j, 权重], ...]。 */
export interface CodeGraph {
  readonly n: number;
  readonly adj: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
}
