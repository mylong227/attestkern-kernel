export const WORKSPACE_TRUST_IGNORE_REASONS = ['untrusted', 'policy-floor'] as const;

export type WorkspaceTrustIgnoreReason = (typeof WORKSPACE_TRUST_IGNORE_REASONS)[number];
