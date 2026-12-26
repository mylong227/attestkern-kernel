import { z } from 'zod';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import type { NetworkEgressOptions } from '../../contracts/ports/runtime/sandbox/networkEgressOptions.ts';
import { SsrfPolicy } from '../security/install/policies.ts';
import { NETWORK_EGRESS_SHAPE } from './schema/networkEgressShape.ts';
import { ConfigSectionGuard } from './configSectionGuard.ts';

const hosts = z.array(z.string(), { error: '应为数组' }).readonly();
const blocks = z.array(z.tuple([z.string(), z.number()]).readonly(), { error: '应为数组' }).readonly();
const policy = z.strictObject({
  metadataHosts: hosts,
  internalSuffixes: hosts,
  ipv4Blocks: blocks,
}, { error: '应为对象' });

const overrides = z.strictObject({
  metadataHosts: hosts.exactOptional(),
  internalSuffixes: hosts.exactOptional(),
  ipv4Blocks: blocks.exactOptional(),
}, { error: '应为对象' });

const checkPolicy = (value: z.infer<typeof overrides>, ctx: z.RefinementCtx): void => {
  try {
    SsrfPolicy.resolveSsrfPolicy(value);
  } catch (error) {
    ctx.addIssue({ code: 'custom', message: ErrorMessage.of(error) });
  }
};

const fileEgress = NETWORK_EGRESS_SHAPE.strict();
const sdkEgress = fileEgress.safeExtend({
  lookup: z.custom<NonNullable<NetworkEgressOptions['lookup']>>(value => typeof value === 'function').optional(),
  onEgress: z.custom<NonNullable<NetworkEgressOptions['onEgress']>>(value => typeof value === 'function').exactOptional(),
  policy: policy.superRefine(checkPolicy).readonly().optional(),
});

// 只有 SDK 可以注入回调和已经解析的策略。文件入口不接受这三个键。
const fileSchema = overrides.extend({
  networkEgress: fileEgress.readonly().optional(),
}).superRefine(checkPolicy);
export const ssrfPolicySchema = overrides.extend({
  networkEgress: sdkEgress.readonly().optional(),
}).superRefine(checkPolicy).readonly();

export class SsrfPolicyValidator {
  public validate(cfg: FileConfig): string | undefined {
    return ConfigSectionGuard.validateSchema('ssrfPolicy', fileSchema, cfg.ssrfPolicy);
  }
}

export const ssrfPolicyValidator = new SsrfPolicyValidator();
