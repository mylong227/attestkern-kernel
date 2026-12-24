import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * AES-256-GCM 密封器（**单一密码学实现**）。
 *
 * 背景（2026-11-07 审计 P1-2）：`CryptoVault` 与 `AesGcmTextCodec` 各手写了一套
 * 「随机 IV + 密文 + 认证标签」与「主密钥派生」，两份实现意味着两份缺陷面。
 * 本类把二者收口为一处：密钥派生、加密、解密（含旧格式兼容）。
 *
 * ## 密钥派生（升级后的口径）
 *
 * - **新格式**：`scrypt(passphrase, APP_SALT, 32)`——把单轮 SHA-256 换成内存硬 KDF，
 *   低熵口令不再能被秒级字典爆破；
 * - **旧格式兼容**：`sha256(passphrase)` 仍然可解（`open` 会依次尝试），保证既有密文
 *   不会因为升级而整体失效；重写同一份数据时自然迁移到新派生。
 *
 * 诚实边界：`APP_SALT` 是应用级固定盐（本地随包加密没有额外的盐存储位），它挡不住
 * 「针对本应用预计算」的攻击，但把通用彩虹表/单轮 SHA-256 的秒破成本抬到 scrypt 的
 * 内存-时间成本。需要每库独立盐时应把盐随密文一起持久化（端口扩展，不在本类承诺内）。
 */
export class AesGcmSealer {
  /** 应用级 KDF 盐（固定值；见类注释的诚实边界）。 */
  private static readonly APP_SALT = 'attestkern-aes-256-gcm-v2';

  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 从口令派生 32 字节主密钥（scrypt，内存硬）。
   *
   * @param secret 可读口令（环境变量 / 密钥文件内容）。
   * @returns 32 字节派生密钥。
   */
  public static derive(secret: string): Buffer {
    return scryptSync(secret, AesGcmSealer.APP_SALT, 32, {
      N: 16_384,
      r: 8,
      p: 1,
      maxmem: 64 * 1024 * 1024,
    });
  }

  /**
   * 旧版派生（单轮 SHA-256），**仅用于解密既有密文**。
   *
   * @param secret 可读口令。
   * @returns 32 字节派生密钥。
   */
  public static legacyDerive(secret: string): Buffer {
    return createHash('sha256').update(secret, 'utf8').digest();
  }

  /**
   * 加密一段明文为 `iv:cipher:tag` 三段式载荷。
   *
   * @param plain 明文。
   * @param key 32 字节主密钥。
   * @returns base64 三段式载荷。
   */
  public static seal(plain: string, key: Buffer): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(Buffer.from(plain, 'utf8')), cipher.final()]);
    return `${iv.toString('base64')}:${encrypted.toString('base64')}:${cipher.getAuthTag().toString('base64')}`;
  }

  /**
   * 解密 `iv:cipher:tag` 载荷（依次尝试给定密钥，支持新旧派生并存）。
   *
   * @param payload 三段式载荷。
   * @param keys 候选主密钥（按优先级；最后一个通常为 legacy）。
   * @returns 明文。
   * @throws Error 载荷格式损坏，或所有密钥都认证失败（fail-closed，绝不返回错误明文）。
   */
  public static open(payload: string, keys: readonly Buffer[]): string {
    const [ivB64, cipherB64, tagB64] = payload.split(':');
    if (ivB64 === undefined || cipherB64 === undefined || tagB64 === undefined) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, `密文格式损坏（期望 iv:cipher:tag 三段）`);
    }
    if (keys.length === 0) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `密文解密失败：没有可用主密钥`);
    }
    let lastError: unknown;
    for (const key of keys) {
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
        decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
        const plain = Buffer.concat([
          decipher.update(Buffer.from(cipherB64, 'base64')),
          decipher.final(),
        ]);
        return plain.toString('utf8');
      } catch (error) {
        lastError = error;
      }
    }
    throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
      `密文认证失败（主密钥不匹配或载荷被篡改）: ${String(ErrorMessage.of(lastError))}`,
    );
  }
}
