import { existsSync } from 'node:fs';
import { delimiter } from 'node:path';
import type { PathBinaryResolverOptions } from './pathBinaryResolver/pathBinaryResolverOptions.ts';

/**
 * 按平台与环境变量计算二进制解析选项的实例服务。
 *
 * 平台名、路径分隔符与存在性判定由构造注入；生产默认读取当前进程平台与
 * `existsSync`，测试可用显式平台和假探测器隔离宿主环境。
 */
export class BinaryPathEnvironment {
  /**
   * @param platform 平台名（`process.platform` 口径；缺省读取当前平台）。
   * @param exists 是否存在判定（缺省 `existsSync`）。
   */
  public constructor(
    private readonly platform: string = process.platform,
    private readonly exists: (candidate: string) => boolean = existsSync,
  ) {}

  /**
   * 根据环境变量与追加目录生成搜索选项（追加目录优先于 PATH）。
   *
   * @param env 环境变量表。
   * @param extraDirectories 追加搜索目录（空串忽略）。
   * @returns 可直接构造解析器的选项（含目录顺序、平台后缀与探测器）。
   */
  public optionsFor(
    env: Readonly<Record<string, string | undefined>>,
    extraDirectories: readonly string[],
  ): PathBinaryResolverOptions {
    const windows = this.platform === 'win32';
    const searchPath = env['PATH'] ?? '';
    const fromPath = searchPath.split(delimiter).filter((entry) => entry !== '');
    const extra = extraDirectories.filter((entry) => entry !== '');
    return {
      directories: [...extra, ...fromPath],
      suffixes: windows ? ['.exe', '.cmd', '.bat', ''] : [''],
      exists: (candidate) => this.exists(candidate),
    };
  }
}
