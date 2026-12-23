export const WORKSPACE_TRUST_SOURCES = ['project', 'profile', 'bundle'] as const;

export type WorkspaceTrustSource = (typeof WORKSPACE_TRUST_SOURCES)[number];
