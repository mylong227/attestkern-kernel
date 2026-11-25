
/** 委派边：父会话的某个事件里产生了子会话。 */
export interface ExecutionGraphEdge {
  readonly parentSessionId: string;
  readonly childSessionId: string;
  /**
   * 父事件流中「委派事件」的叶子哈希（可选但强烈建议）。
   * 给出时复核器会在父事件里找同一哈希——把边锚定到具体事件，防止事后编造边。
   */
  readonly delegationEventHash?: string | undefined;
}
