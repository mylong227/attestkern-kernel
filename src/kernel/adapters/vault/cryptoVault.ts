import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { KvPort } from '../../../contracts/ports/memory/kv/kvPort.ts';
import type { VaultPort } from '../../../contracts/ports/memory/vault/vaultPort.ts';
import { AesGcmSealer } from '../../util/api/secrets.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import { log } from '../../util/api/logging.ts';
import { adapterEnvironment } from '../../config/api/adapterEnvironment.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/**
 * 加密凭据适配器：AES-256-GCM 加密后写入底层 KV，主密钥按级联解析：
 *   1. 环境变量 `ATTESTKERN_VAULT_KEY`（推荐，不落盘）
 *   2. 密钥文件（`--vault-key-file`，权限 0600）
 *   3. 自动生成随机密钥并持久化到密钥文件（首次使用）
 * 满足「node:crypto 加密存储 + 环境变量回退」，可复用任意 {@link KvPort} 后端。
 */
export class CryptoVault implements VaultPort {
  /** 端口名：加密凭据后端标识，与 VaultPort 契约的适配器命名空间一致。 */
  public readonly name = 'crypto';

  /** 底层键值存储端口：密文实际落盘位置。 */
  private readonly kv: KvPort;
  /** 密钥文件路径（主密钥来源优先级 2/3）；未配置则无文件回退。 */
  private readonly keyFile?: string | undefined;
  /** 主密钥来源优先级 1 的环境变量名。 */
  private readonly envVar: string;
  /** 已解析的 32 字节主密钥缓存（懒加载，避免重复读环境变量/文件）。 */
  private key: Buffer | undefined;
  /** 旧派生（单轮 SHA-256）密钥：仅用于解密升级前写入的密文（2026-11-07 审计 P1-2）。 */
  private legacyKey: Buffer | undefined;
  /** 密文载荷缓存：凭据名 → `iv:cipher:tag`，避免重复读 KV。 */
  private readonly cache = new Map<string, string>();

  /**
   * 密文缓存条目上限（2026-10-02 补齐：原实现**无上限**）。
   *
   * 淘汰是**安全的**：唯一真源是底层 KV（`this.kv`），缓存只是「少读一次盘」的加速层，
   * 被淘汰的条目下次读取会原样从 KV 重新载入，不存在丢数据的可能——这与「缓存即真源」的
   * 结构（那种不能随便淘汰）有本质区别。取 256 = 凭据数量合理上界的数倍。
   */
  private static readonly MAX_CACHED_PAYLOADS = 256;

  /** 竞争创建落败后回读胜者密钥的有界重试次数（胜者可能刚创建、尚未写完字节）。 */
  private static readonly RACE_READ_ATTEMPTS = 10;

  /** 竞争回读的基础退避（毫秒；按尝试次数线性增长）。 */
  private static readonly RACE_READ_BACKOFF_MS = 10;

  public constructor(options: {
    /** 底层键值存储端口：密文实际落盘位置。 */
    kv: KvPort;
    /** 主密钥来源优先级 1（默认 `ATTESTKERN_VAULT_KEY`）。 */
    envVar?: string;
    /** 主密钥来源优先级 2/3 的密钥文件（省略则无文件回退）。 */
    keyFile?: string | undefined;
  }) {
    this.kv = options.kv;
    this.envVar = options.envVar ?? 'ATTESTKERN_VAULT_KEY';
    this.keyFile = options.keyFile;
  }

  /** 并发首用的单飞 Promise（2026-11-07 审计 P2：两个并发 setSecret 会各自生成密钥）。 */
  private keyLoading: Promise<Buffer> | undefined;

  /** 解析 32 字节 AES-256 主密钥。
   * @returns 主密钥（优先环境变量，其次密钥文件，均无则自动生成并持久化到密钥文件）。
   */
  private async getKey(): Promise<Buffer> {
    if (this.key !== undefined) {
      return this.key;
    }
    this.keyLoading ??= this.loadKey();
    try {
      return await this.keyLoading;
    } finally {
      this.keyLoading = undefined;
    }
  }

  /**
   * 真正解析密钥（只在单飞窗口内执行一次）。
   * @returns 主密钥。
   */
  private async loadKey(): Promise<Buffer> {
    const fromEnv = adapterEnvironment.current()[this.envVar];
    if (fromEnv !== undefined && fromEnv.length > 0) {
      return this.assignKey(fromEnv);
    }
    if (this.keyFile !== undefined) {
      const existing = await this.readKeyFile(this.keyFile);
      if (existing !== undefined) {
        return this.assignKey(existing);
      }
      return await this.createKeyFile(this.keyFile);
    }
    // 无密钥源 ⇒ 进程内临时密钥：重启后既有密文**不可解**。如实告警，不静默降级。
    const generated = randomBytes(32).toString('hex');
    log.warn('vault.key.ephemeral', {
      envVar: this.envVar,
      note: `未配置环境变量与密钥文件：主密钥仅存活于本进程，重启后旧密文不可解`,
    });
    return this.assignKey(generated);
  }

  /**
   * 读取并校验密钥文件（缺失返回 undefined；存在但形态非法 fail-closed）。
   *
   * 2026-12-12 CR5 P2（R5-p24-3）：旧实现把 `readFile(...).trim()` 直接当口令，对「空文件 /
   * 多令牌内容」静默接受；更糟的是空文件会落进「自动生成」分支被覆盖写——已写密文永久不可解。
   * 这里区分三种情形：不存在（首次使用）→ undefined；存在且合法 → 口令；存在但为空/多令牌 →
   * 结构化拒绝（绝不生成第二把密钥覆盖它）。
   * @param keyFile 密钥文件路径。
   * @returns 合法口令；文件不存在时 undefined。
   * @throws AttestError 文件不可读或形态非法。
   */
  private async readKeyFile(keyFile: string): Promise<string | undefined> {
    let raw: string;
    try {
      raw = (await fs.readFile(keyFile, 'utf8')).trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
        `vault 主密钥文件不可读取（${keyFile}）：${ErrorMessage.of(error)}`,
        { cause: error },
      );
    }
    if (raw.length === 0) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
        `vault 主密钥文件为空（${keyFile}）：拒绝生成第二把密钥覆盖它（请恢复备份或显式删除该文件）`,
      );
    }
    if (!/^\S+$/u.test(raw)) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
        `vault 主密钥文件形态非法（${keyFile}）：应为单个非空白令牌（自动生成的 hex 或口令）`,
      );
    }
    return raw;
  }

  /**
   * 首次使用：**独占创建**随机密钥（`wx` + 0600），竞争落败者回读胜者的密钥。
   *
   * 2026-12-12 CR5 P2（R5-p24-3）：旧实现 `mkdir → writeFile` 覆盖写，两个进程同时首启会
   * 各自生成不同密钥、后写者覆盖，先写者的密文此后永久不可解。`wx` 让「谁创建」成为唯一
   * 裁决点；落败者绝不覆盖，回读胜者密钥（与 `AesGcmTextCodec` 本轮修法同口径）。
   * @param keyFile 密钥文件路径。
   * @returns 主密钥。
   * @throws AttestError 写入失败或竞争后仍读不出内容。
   */
  private async createKeyFile(keyFile: string): Promise<Buffer> {
    const generated = randomBytes(32).toString('hex');
    await fs.mkdir(path.dirname(keyFile), { recursive: true });
    try {
      // mode 0o600 仅 POSIX 生效；Windows 上由 ACL 决定（Node 的 mode 是 no-op）。
      await fs.writeFile(keyFile, generated, { mode: 0o600, flag: 'wx' });
      return this.assignKey(generated);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw new AttestError(ErrorCode.INTERNAL_ERROR, 
          `vault 主密钥文件写入失败（${keyFile}）：${ErrorMessage.of(error)}`,
          { cause: error },
        );
      }
      // 竞争落败：另一个进程已创建密钥文件 —— 回读胜者的密钥，绝不覆盖。
      return this.assignKey(await this.readRacedKey(keyFile));
    }
  }

  /**
   * 竞争落败后的有界回读（胜者可能刚创建文件、内容尚未落全）。
   * @param keyFile 密钥文件路径。
   * @returns 胜者的口令。
   * @throws AttestError 重试窗口内始终读不出合法内容（拒绝生成第二把密钥覆盖）。
   */
  private async readRacedKey(keyFile: string): Promise<string> {
    let last: unknown;
    for (let attempt = 0; attempt < CryptoVault.RACE_READ_ATTEMPTS; attempt += 1) {
      try {
        const raced = await this.readKeyFile(keyFile);
        if (raced !== undefined) {
          log.info('vault.key.race_recovered', { keyFile });
          return raced;
        }
      } catch (error) {
        last = error;
      }
      await new Promise((settle) => {
        setTimeout(settle, CryptoVault.RACE_READ_BACKOFF_MS * (attempt + 1));
      });
    }
    throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
      `vault 主密钥文件已存在但读不出内容（${keyFile}）：拒绝生成第二把密钥覆盖它；原因：${ErrorMessage.of(last)}`,
      { cause: last },
    );
  }

  /**
   * 写入主密钥与旧派生密钥（新格式用 scrypt，旧密文回退 SHA-256）。
   * @param secret 可读口令（环境变量内容、密钥文件内容或随机生成串）。
   * @returns 新派生主密钥。
   */
  private assignKey(secret: string): Buffer {
    const key = AesGcmSealer.derive(secret);
    this.key = key;
    this.legacyKey = AesGcmSealer.legacyDerive(secret);
    return key;
  }

  /** 当前主密钥候选（新格式优先，旧格式兜底）。
   * @returns 候选密钥数组。
   */
  private keyCandidates(): Buffer[] {
    const primary = this.key;
    /* v8 ignore next 5 */
    // 竞态：`close()` 可能与 in-flight 的 getSecret 交错；此处 fail-closed（拒绝用半解析密钥）。
    if (primary === undefined) {
      throw new AttestError(ErrorCode.NOT_READY, `主密钥尚未解析`);
    }
    return this.legacyKey === undefined ? [primary] : [primary, this.legacyKey];
  }

  /** 读单条密文（带缓存）。
   * @param name 凭据名（KV 键）。
   * @returns 缓存或 KV 中的密文载荷；KV 无此条目返回 undefined。
   */
  private async readPayload(name: string): Promise<string | undefined> {
    const hit = this.cache.get(name);
    if (hit !== undefined) {
      return hit;
    }
    const raw = await this.kv.get(name);
    if (raw === undefined) {
      return undefined;
    }
    this.remember(name, raw);
    return raw;
  }

  /** 写入缓存并在超上限时淘汰最早的一条。
   * @param name 凭据名。
   * @param payload 密文载荷。
   * @returns 无返回值。
   */
  private remember(name: string, payload: string): void {
    this.cache.set(name, payload);
    // 每次 remember 只增一条，故溢出量是 0 或 1；按溢出量取最旧的若干条，不依赖迭代器 done。
    const overflow = this.cache.size - CryptoVault.MAX_CACHED_PAYLOADS;
    if (overflow <= 0) {
      return;
    }
    for (const oldest of [...this.cache.keys()].slice(0, overflow)) {
      this.cache.delete(oldest);
    }
  }

  /** 将密文载荷写入 KV 并刷新本地缓存。
   * @param name 凭据名（KV 键）。
   * @param payload 待写入的 `iv:cipher:tag` 载荷。
   * @returns 无返回值。
   */
  private async writePayload(name: string, payload: string): Promise<void> {
    await this.kv.set(name, payload);
    this.remember(name, payload);
  }

  /**
   * 读取凭据并 AES-256-GCM 解密。
   * @param name 凭据名（即底层 KV 的键）。
   * @returns 解密后的明文；底层 KV 无此条目返回 undefined。
   * @throws 密文格式损坏或 GCM 认证标签校验失败时抛错（fail-closed，不返回错误明文）。
   */
  public async getSecret(name: string): Promise<string | undefined> {
    const payload = await this.readPayload(name);
    if (payload === undefined) {
      return undefined;
    }
    await this.getKey();
    return AesGcmSealer.open(payload, this.keyCandidates());
  }

  /**
   * 写入（或覆盖）凭据：每次生成随机 12 字节 IV，AES-256-GCM 加密后以
   * `iv:cipher:tag` 密文落入底层 KV，并刷新本地密文缓存。
   * @param name 凭据名。
   * @param value 明文值。
   * @returns 无返回值。
   */
  public async setSecret(name: string, value: string): Promise<void> {
    const key = await this.getKey();
    await this.writePayload(name, AesGcmSealer.seal(value, key));
  }

  /**
   * 删除凭据：委托底层 KV 删除，并同步失效本地缓存条目。
   * @param name 凭据名。
   * @returns 存在且删除成功返回 true，不存在返回 false。
   */
  public async deleteSecret(name: string): Promise<boolean> {
    const existed = await this.kv.delete(name);
    this.cache.delete(name);
    return existed;
  }

  /** 凭据是否存在（仅查底层 KV 是否有该键，不解密）。
   * @param name 凭据名（KV 键）。
   * @returns 底层 KV 存在该键时为 true。
   */
  public async hasSecret(name: string): Promise<boolean> {
    return this.kv.has(name);
  }

  /** 列出全部凭据名（即底层 KV 全部键，不泄露值）。
   * @returns 全部凭据名列表。
   */
  public async listSecrets(): Promise<readonly string[]> {
    return this.kv.keys();
  }

  /** 清空密文缓存与主密钥引用并关闭底层 KV（不删除密钥文件）。
   * @returns 无返回值。
   */
  public async close(): Promise<void> {
    this.cache.clear();
    this.key = undefined;
    this.legacyKey = undefined;
    await this.kv.close();
  }
}
