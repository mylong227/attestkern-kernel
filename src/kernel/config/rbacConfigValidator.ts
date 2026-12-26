import { z } from 'zod';
import { ConfigSectionGuard } from './configSectionGuard.ts';


/**
 * `rbac` 配置段的严格校验（F3）。
 *
 * 沿 `permissionConfigValidator` / `capabilityConfigValidator` 的既定范式：**只拦"写错了"**
 * （未知子键 / 类型不符），不替运维做策略判断（角色名是否存在由策略层 fail-closed 兜底）。
 *
 * 为什么这一段要严格：**写错角色名或把 `mutating` 写成字符串，会让人以为"权限已收紧"**——
 * 安全档位上的静默忽略代价最高（同 `capability` 段的理由）。
 *
 * @maturity L1 — 未知子键/类型不符/角色表结构三类拒绝 判据钉死
 * @maturityEvidence tests/unit/rbacConfig.test.ts
 */

const flag = z.boolean({ error: '必须是布尔值' });
const names = z.array(z.string({ error: '必须是字符串数组' }), { error: '必须是字符串数组' }).readonly();
const role = z.strictObject({
  allow: names,
  deny: names.optional(),
  mutating: flag.optional(),
}, { error: '必须是对象' }).readonly();

export const rbacSchema = z.strictObject({
  enabled: flag.optional(),
  role: z.string({ error: '必须是非空字符串' }).regex(/\S/u, '必须是非空字符串').optional(),
  roles: z.record(z.string(), role, { error: '必须是「角色名 → 规格」对象' })
    .refine(roles => Object.keys(roles).every(name => name.trim() !== ''), '含空角色名')
    .readonly().optional(),
}, { error: '段必须是对象' }).refine(
  value => value.enabled !== true || value.role !== undefined,
  '启用时必须给出 rbac.role',
).readonly();

/** RBAC 配置校验器。 */
export class RbacConfigValidator {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 校验 `rbac` 段。
   * @param cfg 文件配置（读其 `rbac` 字段）
   * @returns 错误消息；合法时为 undefined
   */
  public static validate(cfg: unknown): string | undefined {
    const raw = (cfg as { readonly rbac?: unknown } | null)?.rbac;
    return ConfigSectionGuard.validateSchema('rbac', rbacSchema, raw);
  }
}
