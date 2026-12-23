/**
 * Chromium 可执行文件定位器。
 *
 * 为什么要单独一个类：`browser_screenshot` 在本机能不能用，**完全取决于找不找得到浏览器**。
 * 「找不到」和「截图为空」是两种完全不同的失败，前者必须给出**可执行**的补救
 * （`CHROME_PATH=...`），后者才是真 bug。故定位逻辑独立成类、返回结构化结果，
 * 且把候选清单做成**可注入**的——测试不该依赖本机恰好装了 Chrome。
 */
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { adapterEnvironment } from '../../config/api/adapterEnvironment.ts';
import type { ChromeLookup } from "./chromeLocator/chromeLookup.ts";
export type { ChromeLocatorOptions } from "./chromeLocator/chromeLocatorOptions.ts";
export type { ChromeLookup } from "./chromeLocator/chromeLookup.ts";

import type { ChromeLocatorOptions } from "./chromeLocator/chromeLocatorOptions.ts";

/**
 * Chromium 可执行文件定位器（纯静态、无状态）。
 */
export class ChromeLocator {
  public constructor(
    private readonly exists: (path: string) => boolean,
    private readonly environment: () => NodeJS.ProcessEnv,
    private readonly platform: NodeJS.Platform,
  ) {}

  /** 环境变量名：本仓既有约定 `ATTESTKERN_CHROME_PATH` 优先，其次通用的 `CHROME_PATH`。 */
  public readonly ENV_KEYS = ['ATTESTKERN_CHROME_PATH', 'CHROME_PATH'] as const;

  /** POSIX 下在 `PATH` 里按名查找的命令（Windows 上不看 `PATH`——那里 Chrome 从不入 `PATH`）。 */
  public readonly PATH_COMMANDS = [
    'google-chrome',
    'google-chrome-stable',
    'chromium',
    'chromium-browser',
    'microsoft-edge',
    'microsoft-edge-stable',
  ] as const;

  /**
   * 按优先级给出全部候选路径（不判存在性，便于测试与排错）。
   *
   * 顺序即优先级：显式指定 → 环境变量 → 平台已知安装位置 → `PATH` 扫描。
   *
   * @param options 定位选项（可注入）。
   * @returns 去重后的候选路径列表。
   */
  public candidates(options: ChromeLocatorOptions = {}): readonly string[] {
    const env = options.env ?? this.environment();
    const platform = options.platform ?? this.platform;
    const out: string[] = [];

    this.push(out, options.explicit ?? '');
    for (const key of this.ENV_KEYS) {
      this.push(out, env[key] ?? '');
    }
    for (const path of this.knownInstalls(platform, env)) {
      this.push(out, path);
    }
    for (const path of this.pathScan(platform, env, options.pathCommands)) {
      this.push(out, path);
    }
    return out;
  }

  /**
   * 定位一个可用的 Chromium 可执行文件。
   *
   * @param options 定位选项（可注入）。
   * @returns 结构化结果：命中给路径与已查清单，未命中给完整已查清单。
   */
  public readonly locate = (options: ChromeLocatorOptions = {}): ChromeLookup => {
    const exists = options.exists ?? this.exists;
    const searched = this.candidates(options);
    for (const candidate of searched) {
      if (exists(candidate)) {
        return { executable: candidate, searched };
      }
    }
    return { executable: null, searched };
  };

  /**
   * 平台已知安装位置。
   *
   * @param platform 平台名（`win32` / `darwin` / 其它视为 Linux）。
   * @param env 环境变量表（Windows 上用于拼 `LOCALAPPDATA` / `PROGRAMFILES`）。
   * @returns 绝对路径候选列表。
   */
  private knownInstalls(
    platform: string,
    env: Readonly<Record<string, string | undefined>>,
  ): readonly string[] {
    if (platform === 'win32') {
      const local = env['LOCALAPPDATA'] ?? '';
      const pf = env['PROGRAMFILES'] ?? 'C:\\Program Files';
      const pf86 = env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)';
      return [
        join(pf, 'Google/Chrome/Application/chrome.exe'),
        join(pf86, 'Google/Chrome/Application/chrome.exe'),
        local === '' ? '' : join(local, 'Google/Chrome/Application/chrome.exe'),
        join(pf86, 'Microsoft/Edge/Application/msedge.exe'),
        join(pf, 'Microsoft/Edge/Application/msedge.exe'),
      ].filter((path) => path !== '');
    }
    if (platform === 'darwin') {
      return [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      ];
    }
    return [
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
    ];
  }

  /**
   * 在 `PATH` 上按命令名解析（纯 Node，不 spawn `which`——Windows 上根本没有 `which`）。
   *
   * @param platform 平台名（`win32` 直接返回空）。
   * @param env 环境变量表（读 `PATH`）。
   * @param commands 命令名列表（缺省用 {@link this.PATH_COMMANDS}）。
   * @returns 候选绝对路径列表。
   */
  private pathScan(
    platform: string,
    env: Readonly<Record<string, string | undefined>>,
    commands: readonly string[] | undefined,
  ): readonly string[] {
    if (platform === 'win32') {
      return [];
    }
    const dirs = (env['PATH'] ?? '').split(delimiter).filter((dir) => dir !== '');
    const names = commands ?? this.PATH_COMMANDS;
    const out: string[] = [];
    for (const dir of dirs) {
      for (const name of names) {
        out.push(join(dir, name));
      }
    }
    return out;
  }

  /**
   * 追加非空且未出现过的候选（去重保持首次出现的位置，即优先级）。
   *
   * @param out 收集数组。
   * @param value 候选路径。
   * @returns 无返回值。
   */
  private push(out: string[], value: string): void {
    const trimmed = value.trim();
    if (trimmed !== '' && !out.includes(trimmed)) {
      out.push(trimmed);
    }
  }
}

export const chromeLocator = new ChromeLocator(existsSync, () => adapterEnvironment.current(), process.platform);
