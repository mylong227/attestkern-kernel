/** 沙箱拒绝归类（G3：用于升级审批与可观测性归因）。 */
export const SANDBOX_DENIAL_CATEGORIES = ['path', 'command', 'network', 'os', 'other'] as const;

export type SandboxDenialCategory = (typeof SANDBOX_DENIAL_CATEGORIES)[number];
