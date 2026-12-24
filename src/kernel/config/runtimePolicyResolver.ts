import { ENV } from '../../contracts/ports/config/envName.ts';
import { REASONING_POLICY_ENV } from '../../contracts/ports/model/reasoningEffort.ts';
import { ConfigError } from '../../contracts/errors/configError.ts';
import { EnforcementModeResolver } from '../core/api/enforcement.ts';
import { RuntimeFlags } from '../core/api/policy.ts';
import { egressPolicy } from '../security/api/egress.ts';
import { log } from '../util/api/logging.ts';
import { runtimePolicySlice } from './slices/runtimePolicySlice.ts';

/** 在启动边界解释旧环境值。保留空串、0 和小数在各键上的不同含义。 */
export class RuntimePolicyResolver {
  public resolve(environment: Readonly<NodeJS.ProcessEnv>): RuntimeFlags {
    const env = Object.freeze({ ...environment });
    const policy = runtimePolicySlice.parseConfig(this.rawOf(env));
    return new RuntimeFlags(env, Object.freeze(policy));
  }

  /** 安全开关不能靠拼错的值关闭。保留各键已支持的输入形式。 */
  public validateStartup(env: Readonly<NodeJS.ProcessEnv>): void {
    for (const name of [
      ENV.approvalSuspend, ENV.agentsSkills, ENV.egressProxy, ENV.egressAllowPrivate,
      ENV.memoryTrustedOnly, ENV.planningGuard, ENV.reviewBlock, ENV.sandboxStrict,
      ENV.ssrfStrict, ENV.loopguard, ENV.allowLocalNative, ENV.allowRemotePlugins,
      ENV.pluginRequireOsSandbox, ENV.pluginRequireSignature, ENV.pluginWorkerPermission,
      ENV.memoryGovernance, ENV.memoryForgetting, ENV.embedPreload,
    ]) {
      const raw = env[name];
      // 旧 .agents 入口只承认字面量 1，历史字符串 true 仍明确表示不授权。
      if (name === ENV.agentsSkills && raw === 'true') continue;
      if (raw !== undefined && raw !== '0' && raw !== '1') throw new ConfigError(`${name} 必须是 0 或 1`);
    }
    const intent = env[ENV.intentPolicy];
    if (intent !== undefined && !EnforcementModeResolver.MODES.some(mode => mode === intent)) {
      throw new ConfigError(`${ENV.intentPolicy} 安全档位非法`);
    }
    const shell = env[ENV.shellPolicy];
    if (shell !== undefined && shell !== 'audit' && shell !== 'enforce') {
      throw new ConfigError(`${ENV.shellPolicy} 安全档位非法`);
    }
    const exposure = env[ENV.toolExposure]?.trim().toLowerCase();
    if (exposure !== undefined && !['off', 'plan', 'monotonic'].includes(exposure)) {
      throw new ConfigError(`${ENV.toolExposure} 工具暴露档位非法`);
    }
    this.validateAdapters(env);
  }

  /** 独立构造器仍兼容旧回退，宿主启动时拒绝无法生效的显式值。 */
  private validateAdapters(env: Readonly<NodeJS.ProcessEnv>): void {
    const engine = env[ENV.browserEngine];
    if (engine && engine !== 'cdp' && engine !== 'playwright') {
      throw new ConfigError(`${ENV.browserEngine} 必须是 cdp 或 playwright`);
    }
    const reasoning = env[REASONING_POLICY_ENV]?.trim().toLowerCase();
    if (reasoning && reasoning !== 'balanced' && reasoning !== 'off') {
      throw new ConfigError(`${REASONING_POLICY_ENV} 必须是 balanced 或 off`);
    }
    const ports = env[ENV.egressAllowPorts];
    if (ports?.trim() && egressPolicy.ports(ports).length === 0) {
      throw new ConfigError(`${ENV.egressAllowPorts} 必须包含 1 至 65535 范围内的端口`);
    }
    for (const name of [ENV.modelRequestTimeoutMs, ENV.selfVerifyTimeoutMs]) {
      const raw = env[name]?.trim();
      if (!raw) continue;
      const ms = Number(raw);
      if (!Number.isFinite(ms) || (name === ENV.selfVerifyTimeoutMs && ms < 1)) {
        throw new ConfigError(`${name} 超时毫秒数非法`);
      }
    }
  }

  public rawOf(env: Readonly<NodeJS.ProcessEnv>) {
    return {
      loopGuardEnabled: env[ENV.loopguard] === undefined ? undefined : env[ENV.loopguard] !== '0',
      loopMaxMs: this.duration(env, ENV.loopMaxMs),
      loopSoftMs: this.duration(env, ENV.loopSoftMs),
      skillBudgetChars: this.integer(env, ENV.skillBudgetChars),
      maxOutputTokens: this.integer(env, ENV.maxOutputTokens),
      turnTokenBudget: this.integer(env, ENV.turnTokenBudget),
      softTokenBudget: this.integer(env, ENV.turnSoftTokenBudget, true),
      contextWindow: this.integer(env, ENV.contextWindow),
    };
  }

  private integer(env: Readonly<NodeJS.ProcessEnv>, name: string, allowZero = false): number | undefined {
    const raw = env[name];
    if (raw === undefined || raw === '') return undefined;
    const value = Number(raw);
    if (Number.isFinite(value) && (allowZero ? value >= 0 : value > 0)) return Math.floor(value);
    log.warn('runtimeFlags.invalid_integer', { name, from: 'env', source: 'default' });
    return undefined;
  }

  private duration(env: Readonly<NodeJS.ProcessEnv>, name: string): number | undefined {
    const raw = env[name];
    if (raw === undefined || raw.trim() === '') return undefined;
    const value = Number(raw);
    if (Number.isInteger(value) && value >= 0) return value === 0 ? 0 : value;
    log.warn('runtimeFlags.invalid_duration', { name, from: 'env', source: 'default' });
    return undefined;
  }
}

export const runtimePolicyResolver = new RuntimePolicyResolver();
