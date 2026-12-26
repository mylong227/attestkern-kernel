import { z } from 'zod';
import { ENFORCEMENT_MODES } from '../../../contracts/ports/security/enforcementMode.ts';
import { CONTENT_TRUST_TIERS } from '../../../contracts/ports/security/trustTier.ts';
import { ConfigSlice } from '../schema/configSlice.ts';

const mode = z.enum(ENFORCEMENT_MODES);
const count = z.number().int().nonnegative().optional();
const verificationFields = {
  enabled: z.boolean(),
  command: z.string().optional(),
  cooldownMs: count,
  maxRunsPerSession: count,
  timeoutMs: count,
  maxOutputBytes: count,
  maxDigestLines: count,
};

// 缺省由宿主和各策略按原语义解释。关闭防护也不能跳过对显式参数的检查。
const schema = z.strictObject({
  ctaMode: mode.optional(),
  promptInjectionGuard: z.union([z.boolean(), mode]).optional(),
  promptInjectionGuardWeakPolicy: z.enum(['block', 'observe']).optional(),
  promptInjectionGuardThresholds: z.partialRecord(z.enum(CONTENT_TRUST_TIERS), z.number().int().positive()).readonly().optional(),
  selfVerify: z.strictObject(verificationFields).readonly().optional(),
});

export const toolSafetySlice = new ConfigSlice('toolSafety', 'policy-safety', schema, [], []);
