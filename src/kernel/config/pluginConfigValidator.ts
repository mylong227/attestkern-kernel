import { z } from 'zod';
import { ALL_PERMISSIONS } from '../plugin/install/permissions.ts';
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import { ConfigSectionGuard } from './configSectionGuard.ts';

const onlyError = '必须是非空字符串数组';
const permissionsError = '必须是字符串数组';
const permission = z.string({ error: permissionsError }).pipe(
  z.enum(ALL_PERMISSIONS, { error: `含未知权限（允许：${ALL_PERMISSIONS.join(' / ')}）` }),
);

// 保留显式的空列表，目录与标识符只检查非空，交由插件装配器按原值解析。
export const pluginSchema = z.strictObject({
  requireCompatibility: z.boolean({ error: '必须是布尔值' }).optional(),
  enabled: z.boolean({ error: '必须是布尔值' }).optional(),
  dir: z.string({ error: '必须是非空字符串' }).regex(/\S/u, '必须是非空字符串').optional(),
  only: z.array(z.string({ error: onlyError }), { error: onlyError })
    .refine(ids => ids.every(id => id.trim() !== ''), onlyError).readonly().optional(),
  permissions: z.array(permission, { error: permissionsError }).readonly().optional(),
}, { error: '应为对象' }).readonly();

export class PluginConfigValidator {
  public validate(cfg: FileConfig): string | undefined {
    return ConfigSectionGuard.validateSchema('plugin', pluginSchema, cfg.plugin);
  }
}

export const pluginConfigValidator = new PluginConfigValidator();
