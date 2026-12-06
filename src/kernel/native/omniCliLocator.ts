import { existsSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KernelEnv } from '../config/kernelEnv.ts';
import { ErrorCode, OmniError } from '../../contracts/errors/omniError.ts';

/** 定位平台原生产物或显式安装的启动器；缺失即报错。 */
export class OmniCliLocator {
  /** 环境变量覆盖（测试/自定义安装路径）。 */
  private static readonly ENV_KEY = 'OMNI_CLI_BIN';
  /** 可执行文件名（Windows 带扩展名）。 */
  /* v8 ignore next */
  // 平台专属：Windows 主机上非 win32 取值不可达（Linux CI 走该分支）。
  private static readonly BINARY_NAME = process.platform === 'win32' ? 'omni-cli.exe' : 'omni-cli';

  /**
   * 尝试定位；找不到返回 undefined。
   * @returns 二进制绝对路径或 undefined。
   */
  public static tryLocate(): string | undefined {
    const explicit = KernelEnv.current()[OmniCliLocator.ENV_KEY];
    if (explicit !== undefined && explicit !== '' && existsSync(explicit)) {
      return explicit;
    }
    const root = OmniCliLocator.repoRoot();
    for (const candidate of [
      join(root, 'native', `${process.platform}-${process.arch}`, OmniCliLocator.BINARY_NAME),
      join(root, 'target', 'release', OmniCliLocator.BINARY_NAME),
      join(root, 'target', 'debug', OmniCliLocator.BINARY_NAME),
    ]) {
      if (existsSync(candidate)) return candidate;
    }
    const path = KernelEnv.current()['PATH'] ?? '';
    for (const dir of path.split(delimiter)) {
      if (dir === '') continue;
      const candidate = join(dir, OmniCliLocator.BINARY_NAME);
      if (existsSync(candidate)) return candidate;
    }
    return undefined;
  }

  /**
   * 定位；找不到即抛错。
   * @returns 二进制绝对路径。
   * @throws 找不到时给出可执行的构建/安装提示。
   */
  public static locate(): string {
    const found = OmniCliLocator.tryLocate();
    if (found !== undefined) return found;
    throw new OmniError(ErrorCode.UNKNOWN, 
      `windows-native 需要 omni-cli 二进制（原生写隔离启动器）：` +
        `请运行 npm run native:build，` +
        `或设置 OMNI_CLI_BIN 指向已安装的 omni-cli`,
    );
  }

  /**
   * 由当前文件位置向上找到仓根（源码 `src/native` 与产物 `dist/src/native` 都适用）。
   * @returns 仓根绝对路径；找不到 package.json 时退回上两级。
   */
  private static repoRoot(): string {
    let dir = dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 5; i += 1) {
      if (existsSync(join(dir, 'package.json'))) return dir;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  }
}
