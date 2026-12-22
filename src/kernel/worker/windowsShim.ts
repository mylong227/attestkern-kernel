import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, resolve } from 'node:path';
import type { WindowsShimCommand } from "./windowsShim/windowsShimCommand.ts";
export type { WindowsShimCommand } from "./windowsShim/windowsShimCommand.ts";

/**
 * Windows 命令解析（把 npm `.cmd` 垫片还原为 `node <entry.js>`）。
 *
 * 为什么必须做：`CliWorker` 原先把 `shell:true` 的 argv 交给 cmd，模型可控的 task 里一个
 * `&` 就能执行第二条命令（2026-10-18 审查 P0）。直接 `spawn(.cmd, …, {shell:false})` 又会
 * EINVAL；因此解析 npm 垫片、绕过 cmd 是唯一既不注入也不破坏本实现类 CLI 的路径。
 *
 * 解析只支持**可证明的形态**：`SET "VAR=%~dp0\..."` + 最后一行 `"%NODE%" "%ENTRY%" %*`。
 * 认不出就返回 undefined / `isBatch` 为 true，由调用方 fail-closed。
 */
export class WindowsShim {
  public constructor(
    private readonly files: Pick<typeof import('node:fs'), 'existsSync' | 'readFileSync'> = { existsSync, readFileSync },
    private readonly execute: typeof execFileSync = execFileSync,
    private readonly host: Pick<NodeJS.Process, 'platform' | 'execPath'> = process,
  ) {}

  /** 本次 CLI worker 生命周期内同一命令只解析一次（解析失败也缓存，避免每次 spawn 都起 where.exe）。 */
  private readonly cache = new Map<string, WindowsShimCommand | null>();

  /** 裸名定位器（Windows 自带）。 */
  private readonly WHERE_COMMAND = 'where.exe';

  /** 裸名定位超时（毫秒）：where 卡住不该拖住整次 spawn。 */
  private readonly LOCATE_TIMEOUT_MS = 5_000;

  /**
   * 解析命令；非 Windows / 非 .cmd 垫片时返回 undefined。
   * @param command 原始命令（裸名或路径）
   * @returns 可安全 spawn 的命令；无法解析时为 undefined
   */
  public resolve(command: string): WindowsShimCommand | undefined {
    if (this.host.platform !== 'win32') return undefined;
    const cached = this.cache.get(command);
    if (cached !== undefined) return cached ?? undefined;
    const resolved = this.resolveUncached(command);
    this.cache.set(command, resolved ?? null);
    return resolved;
  }

  /**
   * 命令是否解析到 `.cmd`/`.bat`（用于“无法安全解析”时 fail-closed）。
   * @param command 原始命令
   * @returns 是批处理垫片时为 true
   */
  public isBatch(command: string): boolean {
    if (this.host.platform !== 'win32') return false;
    const file = this.locate(command);
    if (file === undefined) return false;
    return this.kindOf(file) === 'batch';
  }

  /**
   * 实际解析。
   * @param command 原始命令
   * @returns 可 spawn 的命令或 undefined
   */
  private resolveUncached(command: string): WindowsShimCommand | undefined {
    const file = this.locate(command);
    if (file === undefined) return undefined;
    const kind = this.kindOf(file);
    if (kind === 'host') return { command: file, argsPrefix: [] };
    if (kind !== 'batch') return undefined;
    const entry = this.entryOf(file);
    if (entry === undefined) return undefined;
    return { command: this.host.execPath, argsPrefix: [entry] };
  }

  /**
   * 定位命令文件（裸名经 `where.exe`，路径直接判断存在）。
   * @param command 原始命令
   * @returns 绝对路径或 undefined
   */
  private locate(command: string): string | undefined {
    if (this.files.existsSync(command)) return resolve(command);
    try {
      const out = this.execute(this.WHERE_COMMAND, [command], {
        encoding: 'utf8',
        timeout: this.LOCATE_TIMEOUT_MS,
        windowsHide: true,
      });
      const files = out
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line !== '')
        .filter((line) => this.kindOf(line) !== undefined);
      // 优先真实可执行文件，其次 cmd 垫片（npm 同时提供 .cmd/.ps1）。
      return (
        files.find((file) => this.kindOf(file) === 'host') ?? files[0]
      );
    } catch {
      return undefined;
    }
  }

  /**
   * 从 npm `.cmd` 垫片里解析 JS 入口。
   * @param shimPath 垫片绝对路径
   * @returns JS 入口绝对路径或 undefined
   */
  private entryOf(shimPath: string): string | undefined {
    let text: string;
    try {
      text = this.files.readFileSync(shimPath, 'utf8');
    } catch {
      return undefined;
    }
    const base = dirname(shimPath);
    const vars = this.shimVariables(text, base);
    // 最后一行带 `%*` 的调用才是真正的入口（前面的 FOR/IF 只是探测前缀）。
    const callLine = text
      .split(/\r?\n/u)
      .reverse()
      .find((line) => this.isCallLine(line));
    if (callLine === undefined) return undefined;
    const expandedLine = callLine.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/gu, (_all, name: string) => {
      return vars.get(name.toUpperCase()) ?? '';
    });
    // 正则 `([^"]+)` 保证组 1 恒存在（空引号对不匹配），故无需再过滤空 token。
    const quoted = [...expandedLine.matchAll(/"([^"]+)"/gu)].map((match) => match[1] as string);
    const entry = quoted.find((token) => this.isJavaScriptEntry(token));
    if (entry === undefined) return undefined;
    const absolute = isAbsolute(entry) ? entry : resolve(base, entry);
    return this.files.existsSync(absolute) ? absolute : undefined;
  }

  /**
   * 解析垫片里的 `SET "VAR=..."` 赋值（展开 `%~dp0` / `%dp0%`）。
   * @param text 垫片全文
   * @param base 垫片所在目录（`%~dp0` 的展开值）
   * @returns 变量名（大写）→ 值
   */
  private shimVariables(text: string, base: string): Map<string, string> {
    const vars = new Map<string, string>();
    for (const match of text.matchAll(/^\s*SET\s+"([^"=]+)=([^"]*)"\s*$/gim)) {
      // 正则保证两组合均命中，故直接用非空断言（`?? ''` 会引入恒假的运行期分支）。
      const name = match[1]!.trim().toUpperCase();
      const value = match[2]!;
      const expanded = value.replace(/%~dp0/giu, `${base}\\`).replace(/%dp0%/giu, `${base}\\`);
      vars.set(name, expanded);
    }
    return vars;
  }

  /**
   * 是否是可执行入口行（带 `%*` 且不是探测前缀）。
   * @param line 垫片单行
   * @returns 是真正的调用行时返回 true
   */
  private isCallLine(line: string): boolean {
    return line.includes('%*') && !/^\s*(?:FOR|IF)\b/iu.test(line.trim());
  }

  /**
   * 是否是 JS 入口 token。
   * @param token 引号内 token
   * @returns `.js` / `.cjs` / `.mjs` 时返回 true
   */
  private isJavaScriptEntry(token: string): boolean {
    return /\.(?:c|m)?js$/iu.test(token);
  }

  /** 定位与执行共用同一套扩展名判定，未知类型不能作为宿主启动。 */
  private kindOf(file: string): 'host' | 'batch' | undefined {
    const ext = extname(file).toLowerCase();
    if (ext === '.exe' || ext === '.com') return 'host';
    if (ext === '.cmd' || ext === '.bat') return 'batch';
    return undefined;
  }
}
