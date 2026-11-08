
import { KernelTexts } from '../util/kernelTexts.ts';/**
 * MCP 认证配置校验（2026-10-22）。
 *
 * 从 `configError.ts` 外移：该文件已到 810 行铁律上限；校验逻辑独立成类，
 * 也便于将来与 OAuth 交互式授权配置复用同一份白名单。
 *
 * 本类只返回错误消息，不抛 `ConfigError`——避免 `configError ↔ validator` 的循环依赖。
 */

/** MCP `auth` 段校验器。 */
export class McpAuthConfigValidator {
  /**
   * 校验认证段（fail-closed；未知 type/字段类型错一律拒绝）。
   * @param raw 原始 auth 值。
   * @param where 诊断位置。
   * @returns 错误消息；合法为 undefined。
   */
  public static validate(raw: unknown, where: string): string | undefined {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return KernelTexts.get('mcpAuthConfigValidator.validate.result.1', { arg0: String(where) });
    }
    const auth = raw as Record<string, unknown>;
    const type = auth['type'];
    if (type !== 'none' && type !== 'bearer' && type !== 'oauth') {
      return KernelTexts.get('mcpAuthConfigValidator.validate.result.2', { arg0: String(where) });
    }
    const allowed: Readonly<Record<'none' | 'bearer' | 'oauth', ReadonlySet<string>>> = {
      none: new Set(['type']),
      bearer: new Set(['type', 'token', 'tokenEnv']),
      oauth: new Set([
        'type',
        'accessToken',
        'tokenEnv',
        'resource',
        'authorizationServer',
        'tokenEndpoint',
        'clientId',
        'clientSecret',
        'clientSecretEnv',
        'scopes',
      ]),
    };
    for (const key of Object.keys(auth)) {
      if (!allowed[type].has(key)) {
        return KernelTexts.get('mcpAuthConfigValidator.validate.result.3', { arg0: String(where), arg1: String(key), arg2: String(type) });
      }
    }
    for (const key of [
      'token',
      'tokenEnv',
      'accessToken',
      'resource',
      'authorizationServer',
      'tokenEndpoint',
      'clientId',
      'clientSecret',
      'clientSecretEnv',
    ]) {
      if (auth[key] !== undefined && typeof auth[key] !== 'string') {
        return KernelTexts.get('mcpAuthConfigValidator.validate.result.4', { arg0: String(where), arg1: String(key) });
      }
    }
    if (auth['scopes'] !== undefined) {
      if (
        !Array.isArray(auth['scopes']) ||
        auth['scopes'].some((scope) => typeof scope !== 'string')
      ) {
        return KernelTexts.get('mcpAuthConfigValidator.validate.result.5', { arg0: String(where) });
      }
    }
    return undefined;
  }
}
