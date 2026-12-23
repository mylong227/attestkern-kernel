import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { Dpapi } from '../util/api/windowsProtection.ts';
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * 配置里的 Windows DPAPI 凭据读写（2026-10-21）。
 *
 * 写：`seal` 把 `apiKey` / `providerKeys` 加密成 `apiKeyDpapi` / `providerKeysDpapi` 并删明文；
 * 读：`open` 反向解密。只在 Windows 生效——非 Windows 保持明文 + 配置文件 0600，
 * 绝不假装“已加密”（读方拿不到 `apiKey` 时应明确报缺 Key，而不是静默）。
 */
export class DpapiConfig {
  public constructor(private readonly create: () => Pick<Dpapi, 'available' | 'protect' | 'unprotect'>) {}

  /**
   * 解密配置中的 DPAPI 字段（读路径）。
   * @param config 原始配置（可能含 `apiKeyDpapi` / `providerKeysDpapi`）。
   * @returns 解密后的配置（内存里只留 `apiKey` / `providerKeys`）。
   * @throws Error 密文无法解密（换了 Windows 用户/配置被拷到别的机器）时抛出。
   */
  public open(config: FileConfig): FileConfig {
    const api = this.create();
    if (!api.available()) {
      return config;
    }
    const out: Record<string, unknown> = { ...config };
    if (typeof config.apiKeyDpapi === 'string' && config.apiKey === undefined) {
      out['apiKey'] = this.unprotect(api, config.apiKeyDpapi, 'apiKeyDpapi');
    }
    if (config.providerKeysDpapi !== undefined && config.providerKeys === undefined) {
      const keys: Record<string, string> = {};
      for (const [vendor, cipher] of Object.entries(config.providerKeysDpapi)) {
        keys[vendor] = this.unprotect(api, cipher, `providerKeysDpapi["${vendor}"]`);
      }
      out['providerKeys'] = keys;
    }
    // 不变量：解密后的配置里**不得**同时保留密文形态（读方拿错形态）。
    // 需要「看到声明键」的消费方（工作区信任清单）在调用本方法前自行保留原始声明。
    delete out['apiKeyDpapi'];
    delete out['providerKeysDpapi'];
    return out as FileConfig;
  }

  /**
   * 加密配置中的凭据（写路径）。
   * @param config 内存配置（含明文 `apiKey` / `providerKeys`）。
   * @returns 待落盘配置（Windows 下凭据字段变为 DPAPI 密文）。
   * @throws Error DPAPI 加密失败（PowerShell 不可用等）时抛出，避免静默回退明文。
   */
  public seal(config: FileConfig): FileConfig {
    const api = this.create();
    if (!api.available()) {
      return config;
    }
    const out: Record<string, unknown> = { ...config };
    if (typeof config.apiKey === 'string' && config.apiKey !== '') {
      out['apiKeyDpapi'] = api.protect(config.apiKey);
      delete out['apiKey'];
    }
    if (config.providerKeys !== undefined) {
      const encrypted: Record<string, string> = {};
      for (const [vendor, key] of Object.entries(config.providerKeys)) {
        encrypted[vendor] = api.protect(key);
      }
      if (Object.keys(encrypted).length > 0) {
        out['providerKeysDpapi'] = encrypted;
        delete out['providerKeys'];
      }
    }
    return out as FileConfig;
  }

  /**
   * 解一条密文并把底层错误转成可行动的配置错误。
   * @param cipher 密文。
   * @param field 字段名（用于报错定位）。
   * @returns 明文。
   */
  private unprotect(api: Pick<Dpapi, 'unprotect'>, cipher: string, field: string): string {
    try {
      return api.unprotect(cipher);
    } catch (error) {
      const reason = ErrorMessage.of(error);
      throw new AttestError(ErrorCode.INTERNAL_ERROR, 
        `配置字段 ${String(field)} 解密失败（${String(reason)}）：DPAPI 密文只能由同一 Windows 用户解密；` +
          `若配置被拷到别的机器/用户，请重新填写 API Key。`,
      );
    }
  }
}

// 同一份配置内的重复密钥可复用结果，读写结束即释放明密文引用。
export const dpapiConfig = new DpapiConfig(() => new Dpapi());
