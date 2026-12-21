/** 一次遍历的起点、相对路径基准和调用方的输出列表。 */
export interface WalkTarget {
  readonly root: string;
  readonly absRoot: string;
  readonly out: string[];
}
