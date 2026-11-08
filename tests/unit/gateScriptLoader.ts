/**
 * 门禁脚本加载器（测试专用）：`scripts/*.mjs` 是纯 ESM 门禁，没有 `.d.ts`，
 * 也不在 `tsconfig.test.json` 的 include 内——测试用运行时文件 URL 动态 import，
 * 在不改 tsconfig 的前提下直接测门禁的类方法（in-process，不 spawn、不受管道限制）。
 */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export class GateScriptLoader {
  private constructor() {}

  /**
   * 加载门禁脚本模块。
   *
   * @param root 仓库根（绝对路径）。
   * @param relativePath 相对仓库根的脚本路径，如 `scripts/lib/sourceGraph.mjs`。
   * @returns 模块命名空间（由调用方用最小接口断言）。
   */
  public static async load<T>(root: string, relativePath: string): Promise<T> {
    const url = pathToFileURL(join(root, relativePath)).href;
    return (await import(url)) as T;
  }
}
