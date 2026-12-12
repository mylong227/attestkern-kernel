import { existsSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import type { PathBinaryResolverOptions } from "./pathBinaryResolver/pathBinaryResolverOptions.ts";
export type { PathBinaryResolverOptions } from "./pathBinaryResolver/pathBinaryResolverOptions.ts";

/**
 * 可执行文件定位器：在若干目录里按后缀寻找外部二进制。
 *
 * ## 为什么不直接跑 `which` / `where`
 *
 * ① 那又是一次子进程（为了找一个二进制而先起一个进程，还可能因 PATH 里的
 *    同名脚本而拿到非预期结果）；② 输出格式跨平台不一致；③ 判定「存在」这件事
 *    在本机就是一次 `existsSync`。**存在性用文件系统回答，可用性用一次 `-version` 回答**，
 *    两件事分开才不会出现「找到了但跑不起来」的含糊状态。
 *
 * ## Windows 的后缀必须显式枚举
 *
 * Windows 上 `spawn('ffmpeg')` 不会自动补 `.exe`（Node 只在少数路径上做 PATHEXT 解析），
 * 因此必须自己试 `.exe` → `.cmd` → `.bat` → 无后缀；漏了 `.cmd`/`.bat`
 * 会漏掉 scoop / chocolatey 这类以脚本垫片安装的常见形态。
 */
export class PathBinaryResolver {
  /**
   * @param options 搜索目录、后缀与存在性判定。
   */
  public constructor(private readonly options: PathBinaryResolverOptions) {}

  /**
   * 按当前平台构造默认解析器（生产用）。
   *
   * @param env 环境变量表（缺省用 `process.env`）。
   * @param extraDirectories 追加搜索目录（配置项，优先于 PATH）。
   * @returns 解析器实例。
   */
  public static forEnvironment(
    env: Readonly<Record<string, string | undefined>>,
    extraDirectories: readonly string[],
  ): PathBinaryResolver {
    const windows = process.platform === 'win32';
    const searchPath = env['PATH'] ?? '';
    const fromPath = searchPath.split(delimiter).filter((entry) => entry !== '');
    const extra = extraDirectories.filter((entry) => entry !== '');
    return new PathBinaryResolver({
      directories: [...extra, ...fromPath],
      suffixes: windows ? ['.exe', '.cmd', '.bat', ''] : [''],
      exists: (candidate) => existsSync(candidate),
    });
  }

  /**
   * 定位可执行文件（首个存在的候选）。
   *
   * @param name 可执行文件名（不含后缀，如 `ffmpeg`）；含路径分隔符时按绝对/相对路径直接判定。
   * @returns 可执行文件的绝对或原始路径；找不到时为 `undefined`。
   */
  public resolve(name: string): string | undefined {
    return this.candidates(name)[0];
  }

  /**
   * 列出**全部**存在的候选（按后缀优先级排序，R5/p24-5）。
   *
   * 只取第一个存在候选会让「先装坏/装的是垫片的后一个版本」挡住真正能跑的那一个：
   * PATH 里先出现的 `.exe` 若损坏（架构不符/被杀软删了内容），后面的 `.cmd` 垫片永远轮不到。
   * 定位器据此逐个 `-version` 验证，验证不过才看下一个。
   * @param name 可执行文件名（不含后缀）；含路径分隔符时只返回它自己（存在才返回）。
   * @returns 存在的候选路径（可能为空）。
   */
  public candidates(name: string): string[] {
    if (name.includes('/') || name.includes('\\') || isAbsolute(name)) {
      return this.options.exists(name) ? [name] : [];
    }
    const out: string[] = [];
    for (const directory of this.options.directories) {
      for (const suffix of this.options.suffixes) {
        const candidate = join(directory, `${name}${suffix}`);
        if (this.options.exists(candidate)) {
          out.push(candidate);
        }
      }
    }
    return out;
  }
}
