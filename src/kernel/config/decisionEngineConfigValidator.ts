import { z } from 'zod';
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import { ENFORCEMENT_MODES } from '../../contracts/ports/security/enforcementMode.ts';
import { ConfigSectionGuard } from './configSectionGuard.ts';

const text = z.string({ error: '应为非空字符串' }).regex(/\S/u, '应为非空字符串').optional();
const flag = z.boolean({ error: '应为布尔值' }).optional();
const timeoutError = '应为正有限数（毫秒）';

const decisionEngine = z.strictObject({
  mode: z.enum(ENFORCEMENT_MODES, { error: `只能是 ${ENFORCEMENT_MODES.join(' / ')}` }),
  repo: text,
  pythonPath: text,
  modelDir: text,
  warm: flag,
  trace: flag,
  timeoutMs: z.number({ error: timeoutError }).positive(timeoutError).optional(),
}, { error: '应为对象' });

// 单层文件可以只覆盖部分字段。最终启动配置必须明确模式，启用时由工具装配器核对执行端口。
const fileSection = decisionEngine.partial({ mode: true });
export const decisionEngineSchema = decisionEngine.readonly();

export class DecisionEngineConfigValidator {
  public validate(cfg: FileConfig): string | undefined {
    return ConfigSectionGuard.validateSchema('decisionEngine', fileSection, cfg.decisionEngine);
  }
}

export const decisionEngineConfigValidator = new DecisionEngineConfigValidator();
