import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { TextCodec } from "../../../contracts/ports/memory/textCodec.ts";
import { adapterEnvironment } from '../../config/api/adapterEnvironment.ts';
import { AesGcmSealer } from '../../util/api/secrets.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';
export type { TextCodec } from "../../../contracts/ports/memory/textCodec.ts";

/**
 * @beta
 * AES-256-GCM 文本编解码器（#S28/4.4，与 {@link CryptoVault} 同级密码学强度）。
 *
 * 设计要点：
 * - 每条文本**独立加密**（随机 12 字节 iv），因此底层存储可逐行 append-only，
 *   加密不破坏 `FileLongTermMemory` 的崩溃安全不变量。
 * - 主密钥解析级联：环境变量 `ATTESTKERN_MEMORY_KEY` → 密钥文件（首次使用自动生成并
 *   0600 落盘）→ **无密钥源即 fail-closed 抛错**（2026-11-07 审计 P1-3：旧实现退回
 *   进程内随机密钥，重启后整库记忆静默不可解，等于无声蒸发）。
 * - 密码学原语复用 {@link AesGcmSealer}（scrypt 派生 + 旧 SHA-256 兼容解密）。
 * - 密文载荷：`iv(base64):cipher(base64):tag(base64)`，单字符串，适合逐行 JSONL 存储。
 */
export class AesGcmTextCodec implements TextCodec {
  /** 编解码器名称（标识此 AES-256-GCM 实现）。 */
  public readonly name = 'aes-256-gcm';

  /** 主密钥来源优先级 1 的环境变量名。 */
  private readonly envVar: string;
  /** 主密钥来源优先级 2 的密钥文件路径（首次使用自动生成并 0600 落盘）。 */
  private readonly keyFile?: string | undefined;
  /** 已解析的 32 字节主密钥缓存（懒加载，避免重复读环境变量/文件）。 */
  private key: Buffer | undefined;
  /** 旧派生密钥（仅用于解密升级前写入的行）。 */
  private legacyKey: Buffer | undefined;

  /**
   * @param options 编解码器选项（环境变量名与密钥文件路径，均有默认）。
   */
  public constructor(options?: { envVar?: string; keyFile?: string }) {
    this.envVar = options?.envVar ?? 'ATTESTKERN_MEMORY_KEY';
    this.keyFile = options?.keyFile;
  }

  /** 解析 32 字节 AES-256 主密钥（带缓存）。
   * @returns 主密钥（环境变量 → 密钥文件 → 首次生成的密钥文件）。
   * @throws Error 既无环境变量也无密钥文件路径：拒绝以「进程内随机密钥」静默丢失记忆。
   */
  private resolveKey(): Buffer {
    if (this.key !== undefined) {
      return this.key;
    }
    const fromEnv = adapterEnvironment.current()[this.envVar];
    if (fromEnv !== undefined && fromEnv.length > 0) {
      return this.assignKey(fromEnv);
    }
    if (this.keyFile !== undefined) {
      const existing = AesGcmTextCodec.readKeyFile(this.keyFile);
      if (existing !== undefined) {
        return this.assignKey(existing);
      }
      // 首次使用：**独占创建**随机密钥（0600）。2026-12-12 CR5：旧实现 existsSync → 生成 →
      // 覆盖写，两个进程同时首启会各自生成不同密钥、后写者覆盖，先写者的密文此后永久不可解。
      // `wx` 让「谁创建」成为唯一裁决点；竞争失败者回读胜者的密钥，绝不覆盖。
      const generated = randomBytes(32).toString('hex');
      mkdirSync(dirname(this.keyFile), { recursive: true });
      try {
        writeFileSync(this.keyFile, generated, { mode: 0o600, flag: 'wx' });
        return this.assignKey(generated);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const raced = AesGcmTextCodec.readKeyFile(this.keyFile);
        if (raced !== undefined) {
          return this.assignKey(raced);
        }
        throw new AttestError(
          ErrorCode.VERIFICATION_FAILED,
          `记忆密钥文件已存在但读不出内容（${String(this.keyFile)}）：拒绝生成第二把密钥覆盖它`,
        );
      }
    }
    // fail-closed（2026-11-07 审计 P1-3）：没有持久密钥源时开加密，重启后所有行都解不开；
    // 旧实现静默用进程内随机密钥，等于「本次写入的记忆永久蒸发」。宁可启动失败。
    throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
      `记忆加密已开启但没有密钥源：请设 ${String(this.envVar)} 或提供 keyFile（拒绝以进程内随机密钥静默丢失记忆）`,
    );
  }

  /**
   * 读取密钥文件内容（缺失/空白返回 undefined）。
   * @param path 密钥文件路径。
   * @returns 密钥文本。
   */
  private static readKeyFile(path: string): string | undefined {
    if (!existsSync(path)) return undefined;
    const raw = readFileSync(path, 'utf8').trim();
    return raw.length > 0 ? raw : undefined;
  }

  /**
   * 写入新/旧派生密钥（新格式 scrypt；旧格式 SHA-256 仅用于解密既有行）。
   * @param secret 可读口令。
   * @returns 新派生主密钥。
   */
  private assignKey(secret: string): Buffer {
    const key = AesGcmSealer.derive(secret);
    this.key = key;
    this.legacyKey = AesGcmSealer.legacyDerive(secret);
    return key;
  }

  /**
   * 编码（加密）明文为可落盘字符串（`iv:密文:tag` 的 base64 拼接）。
   * @param text 待加密的明文
   * @returns 密文载荷字符串
   */
  public encode(text: string): string {
    return AesGcmSealer.seal(text, this.resolveKey());
  }

  /**
   * 解码（解密）密文载荷回明文；格式损坏或认证失败时抛错。
   * @param payload 由 `encode` 产生的密文载荷字符串
   * @returns 还原的明文
   */
  public decode(payload: string): string {
    const key = this.resolveKey();
    return AesGcmSealer.open(
      payload,
      // assignKey 同时写入 key 与 legacyKey，故 `legacyKey` 在解密路径必已赋值；`[key]` 分支不可达。
      /* v8 ignore next 1 */
      this.legacyKey === undefined ? [key] : [key, this.legacyKey],
    );
  }
}
