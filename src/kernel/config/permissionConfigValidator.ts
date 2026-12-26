import { z } from 'zod';
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import { RULE_DECISIONS } from '../../contracts/ports/runtime/ruleDecision.ts';
import { ConfigSectionGuard } from './configSectionGuard.ts';

const decision = z.enum(RULE_DECISIONS, {
  error: issue => {
    if (issue.input === undefined) return '缺 decision（必填）';
    const value = typeof issue.input === 'string' ? `取值 "${issue.input}"` : '类型';
    return `${value} 非法，允许 ${RULE_DECISIONS.join(' | ')}`;
  },
});
const selector = z.string({ error: '应为非空字符串' }).min(1, '应为非空字符串').exactOptional();
const rule = z.strictObject({
  decision,
  toolName: selector,
  commandPrefix: selector,
  commandGlob: selector,
}, { error: '应为对象' }).refine(
  value => value.toolName !== undefined || value.commandPrefix !== undefined || value.commandGlob !== undefined,
  '至少需要一个约束（toolName | commandPrefix | commandGlob）',
).readonly();

export const permissionSchema = z.strictObject({
  defaultDecision: decision.exactOptional(),
  rules: z.array(rule, { error: '应为数组' }).readonly().exactOptional(),
}, { error: '应为对象' }).readonly();

/** 文件校验保留规则下标和首错提示，SDK 由访问策略切片读取同一份规则。 */
export class PermissionConfigValidator {
  public validate(cfg: FileConfig): string | undefined {
    return ConfigSectionGuard.validateSchema('permission', permissionSchema, cfg.permission);
  }
}

export const permissionConfigValidator = new PermissionConfigValidator();
