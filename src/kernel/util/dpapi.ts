import { spawnSync } from 'node:child_process';
import { adapterEnvironment } from '../config/api/adapterEnvironment.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * Windows DPAPI 加解密封装（2026-10-21）。
 *
 * 为什么走 PowerShell 而不是原生依赖：DPAPI 的 `CryptProtectData` 没有 Node 内置绑定；
 * Windows PowerShell 的 `ConvertFrom-SecureString`（无 `-Key`）正是 DPAPI（当前用户作用域）
 * 的标准封装。输入/输出都走 stdin/stdout，**不拼命令行**，避免密钥进入进程参数/命令注入。
 *
 * 边界：仅 Windows 可用；非 Windows 返回 `false`，调用方必须保持明文/其它方案，绝不假装加密。
 */
export class Dpapi {
  public constructor(
    private readonly execute: typeof spawnSync = spawnSync,
    private readonly environment: () => NodeJS.ProcessEnv = () => adapterEnvironment.current(),
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  /** 明文 → 密文缓存（同一密钥重复落盘时避免反复起 PowerShell）。 */
  private readonly protectCache = new Map<string, string>();
  /** 密文 → 明文缓存（同一配置文件重复读时避免反复起 PowerShell）。 */
  private readonly unprotectCache = new Map<string, string>();
  /** 缓存条目上限（密钥数量有限；淘汰只影响性能，不影响正确性）。 */
  private readonly MAX_CACHE = 128;

  /**
   * 当前平台是否可用。
   * @returns Windows 上为 true。
   */
  public available(): boolean {
    return this.platform === 'win32';
  }

  /**
   * 用当前 Windows 用户的 DPAPI 加密明文。
   * @param plaintext 明文（API Key 等）。
   * @returns DPAPI 密文（PowerShell 的十六进制串）。
   * @throws 非 Windows、PowerShell 不可用或加密失败时抛错。
   */
  public protect(plaintext: string): string {
    const hit = this.protectCache.get(plaintext);
    if (hit !== undefined) {
      return hit;
    }
    const cipher = this.run(
      [
        '$s = [Console]::In.ReadToEnd()',
        'if ($s.Length -eq 0) { exit 2 }',
        '$sec = ConvertTo-SecureString -String $s -AsPlainText -Force',
        'ConvertFrom-SecureString -SecureString $sec',
      ].join('; '),
      plaintext,
    ).trim();
    this.remember(this.protectCache, plaintext, cipher);
    return cipher;
  }

  /**
   * 解密 DPAPI 密文（必须是同一 Windows 用户加密）。
   * @param ciphertext DPAPI 密文（十六进制串）。
   * @returns 明文。
   * @throws 非 Windows、PowerShell 不可用或解密失败时抛错。
   */
  public unprotect(ciphertext: string): string {
    const hit = this.unprotectCache.get(ciphertext);
    if (hit !== undefined) {
      return hit;
    }
    const plain = this.run(
      [
        '$h = [Console]::In.ReadToEnd().Trim()',
        'if ($h.Length -eq 0) { exit 2 }',
        '$sec = ConvertTo-SecureString -String $h',
        '$b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)',
        'try { [Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($b)) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }',
      ].join('; '),
      ciphertext,
    );
    this.remember(this.unprotectCache, ciphertext, plain);
    return plain;
  }

  /**
   * 写入有界缓存（超限淘汰最早条目）。
   * @param cache 目标缓存。
   * @param key 键。
   * @param value 值。
   * @returns 无返回值。
   */
  private remember(cache: Map<string, string>, key: string, value: string): void {
    if (cache.size >= this.MAX_CACHE) {
      const oldest = cache.keys().next().value;
      if (typeof oldest === 'string') {
        cache.delete(oldest);
      }
    }
    cache.set(key, value);
  }

  /**
   * 纯函数：把 Windows PowerShell 5.1 内置模块目录放到 `PSModulePath` 首位。
   *
   * 从 PowerShell 7 终端启动本进程时，`PSModulePath` 前部是 PS7 模块目录；5.1 会先在
   * 那里命中不兼容的 `Microsoft.PowerShell.Security`，导致 `ConvertTo-SecureString`
   * 无法加载，DPAPI 解密直接失败。此处做环境变量归一化（大小写不敏感去重），
   * 不吞任何解密错误。
   *
   * @param current 现有 `PSModulePath`（`;` 分隔）。
   * @param systemRoot Windows 系统根（缺省从环境读取，最后回落 `C:\Windows`）。
   * @returns 5.1 模块目录在首位的路径列表。
   */
  public modulePathWithWindowsPowerShellFirst(
    current: string,
    systemRoot = this.systemRoot(this.environment()),
  ): string {
    const first = `${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\Modules`;
    const target = first.toLowerCase();
    const parts = current
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part !== '' && part.toLowerCase() !== target);
    return [first, ...parts].join(';');
  }

  /**
   * 调 PowerShell 执行脚本（stdin 传入载荷）。
   * @param script PowerShell 脚本。
   * @param input 写入 stdin 的文本。
   * @returns stdout。
   * @throws 进程启动/退出码失败时抛错（带 stderr）。
   */
  private run(script: string, input: string): string {
    if (!this.available()) {
      throw new AttestError(ErrorCode.NOT_SUPPORTED, `DPAPI 仅在 Windows 可用`);
    }
    const source = this.environment();
    // Windows 环境变量名大小写不敏感：进程里实际键名可能是 `PSMODULEPATH`。
    // 直接 `{...source, PSModulePath}` 会留下两个大小写变体，子进程取到原值 ⇒ 归一化静默失效。
    const env: NodeJS.ProcessEnv = { ...source };
    for (const key of Object.keys(env)) {
      if (key !== 'PSModulePath' && key.toLowerCase() === 'psmodulepath') delete env[key];
    }
    const modulePath = source['PSModulePath'] ?? source['PSMODULEPATH'] ?? '';
    env['PSModulePath'] = this.modulePathWithWindowsPowerShellFirst(modulePath, this.systemRoot(source));
    const result = this.execute(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      {
        input,
        env,
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      },
    );
    if (result.error !== undefined) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `DPAPI PowerShell 启动失败: ${String(result.error.message)}`);
    }
    if (result.status !== 0) {
      throw new AttestError(ErrorCode.NOT_SUPPORTED, 
        `DPAPI PowerShell 退出码 ${String(result.status)}${String(result.stderr ? `: ${result.stderr.trim()}` : '')}`,
      );
    }
    return result.stdout;
  }

  private systemRoot(env: NodeJS.ProcessEnv): string {
    return env['SystemRoot'] ?? env['windir'] ?? 'C:\\Windows';
  }
}
