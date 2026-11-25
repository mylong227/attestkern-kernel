
/** 披露选择：只交某会话的哪些事件（下标 0 起）。 */
export interface OmniKernelDisclosureSelection {
  readonly sessionId: string;
  readonly indices: readonly number[];
}
