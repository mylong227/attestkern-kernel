/**
 * Bundle 补丁层加载器（应用服务，构造注入 reader）。
 *
 * 承担原 `ConfigValidation.loadBundlePatchLayer` 的纯逻辑：解析已读出的补丁文件，
 * 逐 key 归一化校验后合并为单一 config 覆盖层。fs 读取由注入的
 * {@link BundlePatchReader} 完成，校验侧因此不再 import `node:fs`（方案 §9.4 第 1 项）。
 *
 * warn-and-skip 语义不变：未知 key / 类型 / 枚举越界 / 形状非法一律跳过并告警，
 * 绝不 brick 整个配置。
 */
import type { BundlePatchFile } from '../../contracts/ports/config/bundlePatchFile.ts';
import type { BundlePatchReader } from '../../contracts/ports/config/bundlePatchReader.ts';
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { ConfigValidation } from './configError/configValidation.ts';
import { ConfigKeyAliases } from './configKeyAliases.ts';

/** Bundle 补丁层加载器（无状态，依赖来自构造参数）。 */
export class BundlePatchLoader {
  /** @param reader 补丁文件读取端口（组合根注入 fs 实现，测试注入 fake）。 */
  public constructor(private readonly reader: BundlePatchReader) {}

  /**
   * 读取工作区 bundle 补丁层并合并为单一 config 覆盖层。
   * @param workspaceDir 工作区根目录。
   * @returns 归一化后的覆盖层（无补丁时为空）。
   */
  public load(workspaceDir: string): Partial<FileConfig> {
    const out: Record<string, unknown> = {};
    for (const file of this.reader.read(workspaceDir)) {
      const patches = BundlePatchLoader.bundlePatchesOf(file);
      if (patches === undefined) {
        continue;
      }
      for (const patch of patches) {
        if (typeof patch.key !== 'string') {
          continue;
        }
        // 回写用规范键（别名键经 normalizeConfig 归一后取值，否则补丁被静默丢弃）。
        const canonicalKey = ConfigKeyAliases.canonical(patch.key);
        try {
          const single = ConfigValidation.normalizeConfig({ [canonicalKey]: patch.value });
          out[canonicalKey] = (single as Record<string, unknown>)[canonicalKey];
        } catch (error) {
          const reason = ErrorMessage.of(error);
          process.stderr.write(
            `[attestkern] bundle 补丁层忽略非法配置项: ${String(patch.key)}（来自 ${String(file.name)}）；原因：${String(reason)}\n`,
          );
        }
      }
    }
    return out as Partial<FileConfig>;
  }

  /**
   * 读端形状守卫：解析单个补丁文件，形状非法跳过整个文件并告警。
   * @param file 已读出的补丁文件（未受信）。
   * @returns 合法的补丁条目；整份文件不可用时 undefined。
   */
  private static bundlePatchesOf(
    file: BundlePatchFile,
  ): readonly { readonly key?: unknown; readonly value?: unknown }[] | undefined {
    let data: unknown;
    try {
      data = JSON.parse(file.text) as unknown;
    } catch {
      process.stderr.write(`[attestkern] 无法解析 bundle 补丁层: ${String(file.name)}（已跳过）\n`);
      return undefined;
    }
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      process.stderr.write(`[attestkern] bundle 补丁层形状非法: ${String(file.name)}（已跳过）\n`);
      return undefined;
    }
    const raw = (data as { readonly patches?: unknown }).patches;
    if (raw === undefined) {
      return [];
    }
    if (!Array.isArray(raw)) {
      process.stderr.write(`[attestkern] bundle 补丁层 patches 不是数组: ${String(file.name)}（已跳过）\n`);
      return undefined;
    }
    const out: { readonly key?: unknown; readonly value?: unknown }[] = [];
    for (const entry of raw) {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        continue;
      }
      out.push(entry as { readonly key?: unknown; readonly value?: unknown });
    }
    return out;
  }
}
