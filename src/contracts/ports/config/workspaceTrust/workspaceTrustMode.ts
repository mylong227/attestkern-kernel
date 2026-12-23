export const WORKSPACE_TRUST_MODES = ['trusted', 'restricted'] as const;

export type WorkspaceTrustMode = (typeof WORKSPACE_TRUST_MODES)[number];
