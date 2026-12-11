/**
 * wave4 沙箱补测的共享夹具。
 *
 * 三条纪律落在这里：
 *  1. 临时目录一律 `attestkern-cov-m-*` 前缀，用完即删（不把测试副产物留在系统 tmp）；
 *  2. 平台/环境变量的改写必须可回滚，避免同进程其它用例读到伪造的 `process.platform`；
 *  3. 不 spawn 任何真实 OS 沙箱（landlock / seatbelt / bwrap / docker / unshare）——
 *     各用例通过源码自带的注入缝或 `node:child_process` 桩控制探测结果。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** 本波用例统一的临时目录前缀。 */
export const TEMP_DIR_PREFIX = 'attestkern-cov-m-';

/** 临时工作区登记簿：创建即登记，`cleanup()` 一次性删除。 */
export class TempWorkspace {
  private readonly directories: string[] = [];

  /**
   * 建一个唯一临时目录。
   * @param label 语义标签（进入目录名，便于失败时定位用例）。
   * @returns 绝对路径。
   */
  public create(label: string): string {
    const directory = mkdtempSync(join(tmpdir(), `${TEMP_DIR_PREFIX}${label}-`));
    this.directories.push(directory);
    return directory;
  }

  /**
   * 在已创建的临时目录里写一个文件。
   * @param directory 目标目录（通常是本夹具创建的）。
   * @param name 文件名（可含子路径，父目录须已存在）。
   * @param content 文件内容。
   * @returns 文件绝对路径。
   */
  public file(directory: string, name: string, content = ''): string {
    const target = join(directory, name);
    writeFileSync(target, content, 'utf8');
    return target;
  }

  /** 删除本夹具创建过的全部目录（幂等）。 */
  public cleanup(): void {
    for (const directory of this.directories) {
      rmSync(directory, { recursive: true, force: true });
    }
    this.directories.length = 0;
  }
}

/** `process.platform` 的临时改写（源码里用 `process.platform` 做平台判定，无构造注入缝的类用它）。 */
export class ProcessPlatform {
  /**
   * 改写平台并返回还原函数。
   * @param platform 要伪造的平台名。
   * @returns 调用即还原原平台的函数。
   */
  public static override(platform: NodeJS.Platform): () => void {
    const original = process.platform;
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    return () => {
      Object.defineProperty(process, 'platform', { value: original, configurable: true });
    };
  }
}

/** `process.env` 的成组改写：只记录首次旧值，`restore()` 逐键回滚。 */
export class EnvOverrides {
  private readonly saved = new Map<string, string | undefined>();

  /**
   * 设置一个环境变量（undefined = 删除）。
   * @param name 变量名。
   * @param value 新值。
   * @returns 自身，便于链式调用。
   */
  public set(name: string, value: string | undefined): EnvOverrides {
    if (!this.saved.has(name)) {
      this.saved.set(name, process.env[name]);
    }
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
    return this;
  }

  /** 还原全部被改写的变量（幂等）。 */
  public restore(): void {
    for (const [name, value] of this.saved) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
    this.saved.clear();
  }
}
