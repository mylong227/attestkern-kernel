import { existsSync } from 'node:fs';
import { delimiter, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENV } from '../../contracts/ports/config/envName.ts';
import { adapterEnvironment } from '../config/api/adapterEnvironment.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 定位平台原生产物或显式安装的启动器；缺失即报错。 */
export class AttestCliLocator {
  private readonly exists: (path: string) => boolean;
  private readonly environment: () => Readonly<NodeJS.ProcessEnv>;
  private readonly host: { readonly platform: NodeJS.Platform; readonly arch: string };

  public constructor(exists: AttestCliLocator['exists'], environment: AttestCliLocator['environment'], host: AttestCliLocator['host']) {
    this.exists = exists;
    this.environment = environment;
    this.host = host;
  }

  /**
   * 尝试定位；找不到返回 undefined。
   * @returns 二进制绝对路径或 undefined。
   */
  public tryLocate(): string | undefined {
    const env = this.environment();
    const explicit = env[ENV.cliBin];
    if (explicit !== undefined && explicit !== '' && this.exists(explicit)) {
      return explicit;
    }
    const root = this.repoRoot();
    const { platform, arch } = this.host;
    const binary = platform === 'win32' ? 'attestkern-cli.exe' : 'attestkern-cli';
    // 源码仓/任意克隆里的 native/ 产物不可信（克隆即可投放同名 exe）。
    // 只有 npm 安装位置（包根在 node_modules 下）或显式 ATTESTKERN_ALLOW_LOCAL_NATIVE=1 才信任本地产物。
    const installed = root.split(sep).includes('node_modules');
    const allowLocal = installed || env[ENV.allowLocalNative] === '1';
    const localCandidates = [
      join(root, 'native', `${platform}-${arch}`, binary),
      join(root, 'target', 'release', binary),
      join(root, 'target', 'debug', binary),
    ];
    if (allowLocal) {
      for (const candidate of localCandidates) {
        if (this.exists(candidate)) return candidate;
      }
    }
    const path = env['PATH'] ?? '';
    for (const dir of path.split(delimiter)) {
      if (dir === '') continue;
      const candidate = join(dir, binary);
      if (this.exists(candidate)) return candidate;
    }
    return undefined;
  }

  /**
   * 定位；找不到即抛错。
   * @returns 二进制绝对路径。
   * @throws 找不到时给出可执行的构建/安装提示。
   */
  public locate(): string {
    const found = this.tryLocate();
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
  private repoRoot(): string {
    let dir = dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 5; i += 1) {
      if (this.exists(join(dir, 'package.json'))) return dir;
      const parent = dirname(dir);
      // 本文件恒留在包内（源码 src/native 与产物 dist/src/native 都在仓根之下，仓根必有
      // package.json）⇒ 上面的命中分支必先返回；到文件系统根的 break 结构不可达，故不保留。
      dir = parent;
    }
    return join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  }
}

export const attestCliLocator = new AttestCliLocator(
  existsSync, () => adapterEnvironment.current(), { platform: process.platform, arch: process.arch },
);
