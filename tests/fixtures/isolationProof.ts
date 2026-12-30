export const minimumIsolation = { policyVersion: 'test-version', trust: 'unknown', required: [] } as const;
export const isolationProof = {
  backend: 'controlled', platform: process.platform, policyVersion: minimumIsolation.policyVersion,
  expiresAtMs: Number.MAX_SAFE_INTEGER,
  axes: {
    'restricted-read': 'proven', 'workspace-write-only': 'proven',
    'blocked-egress': 'proven', 'constrained-descendants': 'proven',
  },
} as const;
