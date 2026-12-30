import { z } from 'zod';
import type { VerificationReporter } from '../../../contracts/ports/runtime/verificationReporter.ts';
import { ISOLATION_AXES } from '../../../contracts/ports/runtime/sandbox/isolationAxis.ts';
import { ENFORCEMENT_MODES } from '../../../contracts/ports/security/enforcementMode.ts';
import { CONTENT_TRUST_TIERS } from '../../../contracts/ports/security/trustTier.ts';
import { ConfigSlice } from '../schema/configSlice.ts';

const mode = z.enum(ENFORCEMENT_MODES);
const count = z.number().int().nonnegative().optional();
const verificationFields = {
  reporter: z.custom<VerificationReporter>(value =>
    value !== null && typeof value === 'object' && 'begin' in value && typeof value.begin === 'function',
  ).optional(),
  enabled: z.boolean(),
  command: z.string().optional(),
  cooldownMs: count,
  maxRunsPerSession: count,
  timeoutMs: count,
  maxOutputBytes: count,
  maxDigestLines: count,
};

const isolationFields = {
  trust: z.enum(['trusted', 'untrusted', 'unknown']),
  policyVersion: z.string().trim().min(1),
  required: z.array(z.enum(ISOLATION_AXES)).max(ISOLATION_AXES.length)
    .refine(axes => new Set(axes).size === axes.length).readonly(),
};

// 缺省由宿主和各策略按原语义解释。关闭防护也不能跳过对显式参数的检查。
const schema = z.strictObject({
  minimumIsolation: z.strictObject(isolationFields).readonly().optional(),
  ctaMode: mode.optional(),
  promptInjectionGuard: z.union([z.boolean(), mode]).optional(),
  promptInjectionGuardWeakPolicy: z.enum(['block', 'observe']).optional(),
  promptInjectionGuardThresholds: z.partialRecord(z.enum(CONTENT_TRUST_TIERS), z.number().int().positive()).readonly().optional(),
  selfVerify: z.strictObject(verificationFields).readonly().optional(),
});

export const toolSafetySlice = new ConfigSlice('toolSafety', 'policy-safety', schema, [], []);
