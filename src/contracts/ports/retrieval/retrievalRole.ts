/**
 * @beta
 * 可被检索索引的会话内容角色。
 */
export const RETRIEVAL_ROLES = ['user', 'assistant', 'tool', 'system'] as const;

export type RetrievalRole = (typeof RETRIEVAL_ROLES)[number];
