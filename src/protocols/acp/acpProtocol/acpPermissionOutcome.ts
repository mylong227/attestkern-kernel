
/** 权限结果：选中某个选项，或整轮被取消。 */
export type AcpPermissionOutcome =
  { readonly outcome: 'selected'; readonly optionId: string } | { readonly outcome: 'cancelled' };
