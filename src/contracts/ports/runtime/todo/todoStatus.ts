/**
 * @beta
 * 待办状态（值表是唯一来源，类型由值表推导）。
 */
export const TODO_STATUSES = ['pending', 'in_progress', 'completed'] as const;

/** 待办状态（枚举等价；UI/校验/过滤共用一份值表）。 */
export type TodoStatus = (typeof TODO_STATUSES)[number];
