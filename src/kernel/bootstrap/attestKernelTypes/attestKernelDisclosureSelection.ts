
/** 披露选择：只交某会话的哪些事件（下标 0 起）。 */
export interface AttestKernelDisclosureSelection {
  readonly sessionId: string;
  readonly indices: readonly number[];
}
