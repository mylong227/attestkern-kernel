import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
import { bootstrapTexts } from './bootstrapTexts.ts';

/**
 * 按 package.json + defaults/ 双锚点向上定位包根（有界深度，找不到 fail-closed）。
 * 文件存在性由构造注入，默认是同步文件系统检查；实例不持有可变状态。
 */
export class PackageRootLocator {
  /** 向上查找包根的级数上限（随包布局 dist/src/util 需 3 级；留 1 级余量）。 */
  private static readonly MAX_UPWARD_LEVELS = 6;

  public constructor(private readonly exists: (path: string) => boolean = existsSync) {}

  /**
   * 由起始目录向上定位包根。
   * @param start 起始目录（通常是 dirname(fileURLToPath(import.meta.url))）。
   * @returns 最近一个同时含 package.json 与 defaults/ 的目录。
   * @throws AttestError 向上 MAX_UPWARD_LEVELS 级内找不到时抛出。
   */
  public locate(start: string): string {
    let dir = resolve(start);
    for (let depth = 0; depth < PackageRootLocator.MAX_UPWARD_LEVELS; depth += 1) {
      const defaults = join(dir, 'defaults');
      if (this.exists(join(dir, 'package.json')) && this.exists(defaults)) {
        return dir;
      }
      const parent = dirname(dir);
      if (parent === dir) {
        break;
      }
      dir = parent;
    }
    throw new AttestError(ErrorCode.NOT_FOUND,
      bootstrapTexts.get('builtinDefaults.locateRoot', {
        start,
        levels: String(PackageRootLocator.MAX_UPWARD_LEVELS),
      }),
    );
  }
}
