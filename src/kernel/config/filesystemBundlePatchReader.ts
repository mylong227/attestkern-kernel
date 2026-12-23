/**
 * Bundle 补丁层的文件系统读取实现（平台适配层，涉 fs）。
 *
 * 把原 `ConfigValidation.loadBundlePatchLayer` 中的 fs 读取抽出为实例服务，
 * 使配置校验侧不再 import `node:fs`。行为与原实现逐字等价：
 * 目录不存在/列目录失败/读文件失败均 warn-and-skip，绝不抛错 brick 配置。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import type { BundlePatchFile } from '../../contracts/ports/config/bundlePatchFile.ts';
import type { BundlePatchReader } from '../../contracts/ports/config/bundlePatchReader.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { TextBom } from '../../foundation/textBom.ts';

/** 补丁目录相对工作区的路径片段。 */
const PATCH_DIR = '.attestkern/bundle-patches';

/** 文件系统 bundle 补丁读取器（无状态实例）。 */
export class FilesystemBundlePatchReader implements BundlePatchReader {
  /** @inheritdoc */
  public read(workspaceDir: string): readonly BundlePatchFile[] {
    const dir = join(workspaceDir, PATCH_DIR);
    if (!existsSync(dir)) {
      return [];
    }
    let names: readonly string[];
    try {
      names = readdirSync(dir).sort();
    } catch (error) {
      process.stderr.write(
        `[attestkern] 无法读取 bundle 补丁层目录: ${String(dir)}（${String(ErrorMessage.of(error))}，已跳过）\n`,
      );
      return [];
    }
    const out: BundlePatchFile[] = [];
    for (const name of names) {
      if (!name.endsWith('.json')) {
        continue;
      }
      try {
        out.push({ name, text: TextBom.strip(readFileSync(join(dir, name), 'utf8')) });
      } catch {
        // 与原实现等价：读失败与解析失败共用「无法解析」文案（原在一个 try 里）。
        process.stderr.write(`[attestkern] 无法解析 bundle 补丁层: ${String(name)}（已跳过）\n`);
      }
    }
    return out;
  }
}
