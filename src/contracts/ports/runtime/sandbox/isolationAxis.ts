/** 可分别证明的命令执行约束。 */
export const ISOLATION_AXES = [
  'restricted-read', 'workspace-write-only', 'blocked-egress', 'constrained-descendants',
] as const;

export type IsolationAxis = typeof ISOLATION_AXES[number];
