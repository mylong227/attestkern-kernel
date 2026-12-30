import { join } from 'node:path';
import type { AuthZenPolicyConfig } from '../../src/governance.ts';

export const metadata = (version = 'r1') => ({
  id: 'ops', version, source: 'host' as const, contentHash: 'a'.repeat(64), expiresAt: 4_102_444_800_000,
});
export const policy = (root: string, ref = metadata(), active = () => true): AuthZenPolicyConfig => ({
  expectedPolicyHash: ref.contentHash,
  organization: { registryDirectory: join(root, 'pins'), load: () => ref, isActive: active },
  decisionPort: {
    evaluate: () => ({
      decision: 'permit', status: 'matched', policyHash: ref.contentHash,
      policyVersion: ref.version, reasons: ['sensitive-field'],
    }),
  },
});
