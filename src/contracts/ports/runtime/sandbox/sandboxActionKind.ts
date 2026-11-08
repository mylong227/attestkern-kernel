/** 沙箱动作类型。 */
export const SANDBOX_ACTION_KINDS = ['command', 'file_read', 'file_write'] as const;

export type SandboxActionKind = (typeof SANDBOX_ACTION_KINDS)[number];
