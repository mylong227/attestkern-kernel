import { existsSync } from 'node:fs';
import { delimiter, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENV, KernelEnv } from '../config/kernelEnv.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 定位平台原生产物或显式安装的启动器；缺失即报错。 */
export class AttestCliLocator {
  /** 环境变量覆盖（测试/自定义安装路径）。 */
  private static readonly ENV_KEY = ENV.cliBin;
  /** 可执行文件名（Windows 带扩展名）。 */
  // 平台专属：Windows 主机上非 win32 取值不可达（Linux CI 走该分支）。
  /* v8 ignore next */
  private static readonly BINARY_NAME = process.platform === 'win32' ? 'attestkern-cli.exe' : 'attestkern-cli';

  /**
   * 尝试定位；找不到返回 undefined。
   * @returns 二进制绝对路径或 undefined。
   */
  public static tryLocate(): string | undefined {
    const explicit = KernelEnv.current()[AttestCliLocator.ENV_KEY];
    if (explicit !== undefined && explicit !== '' && existsSync(explicit)) {
      return explicit;
    }
    const root = AttestCliLocator.repoRoot();
    // 源码仓/任意克隆里的 native/ 产物不可信（克隆即可投放同名 exe）。
    // 只有 npm 安装位置（包根在 node_modules 下）或显式 ATTESTKERN_ALLOW_LOCAL_NATIVE=1 才信任本地产物。
    const installed = root.split(sep).includes('node_modules');
    const allowLocal = installed || KernelEnv.current()[ENV.allowLocalNative] === '1';
    const localCandidates = [
      join(root, 'native', `${process.platform}-${process.arch}`, AttestCliLocator.BINARY_NAME),
      join(root, 'target', 'release', AttestCliLocator.BINARY_NAME),
      join(root, 'target', 'debug', AttestCliLocator.BINARY_NAME),
    ];
    if (allowLocal) {
      for (const candidate of localCandidates) {
        if (existsSync(candidate)) return candidate;
      }
    }
    // 平台/产物：仓内 native/<platform>-<arch>/ 原生产物存在时上面已提前返回；本兜底
    // 只在「无原生产物且进程环境无 PATH」的极端环境可达（单测无法同时满足这两个条件）。
    /* v8 ignore next */
    const path = KernelEnv.current()['PATH'] ?? '';
    for (const dir of path.split(delimiter)) {
      if (dir === '') continue;
      const candidate = join(dir, AttestCliLocator.BINARY_NAME);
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
    const found = AttestCliLocator.tryLocate();
    if (found !== undefined) return found;
    throw new AttestError(ErrorCode.NOT_CONFIGURED, 
      `windows-native 需要 attestkern-cli 二进制（原生写隔离启动器）：` +
        `请运行 npm run native:build，` +
        `或设置 ATTESTKERN_CLI_BIN 指向已安装的 attestkern-cli`,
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
      // 本文件恒留在包内（源码 src/native 与产物 dist/src/native 都在仓根之下，仓根必有
      // package.json）⇒ 上面的命中分支必先返回；到文件系统根的 break 结构不可达，故不保留。
      dir = parent;
    }
    return join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  }
}
