/** 恢复动作：放行 / 拒绝 / 以新参数重试。 */
export const RESUME_ACTIONS = ['approve', 'deny', 'override'] as const;

export type ResumeAction = (typeof RESUME_ACTIONS)[number];
