import { existsSync, readdirSync, readFileSync } from 'node:fs';
import type { PluginManifest } from './manifest.ts';

/** 插件文件系统适配器。缺目录按空目录处理，存在但不可枚举的目录仍报告错误。 */
export class PluginFiles {
  public exists(path: string): boolean {
    return existsSync(path);
  }

  /** 区分缺失和空目录，便于启动装配记录缺目录告警。 */
  public entries(dir: string): string[] | undefined {
    return this.exists(dir) ? readdirSync(dir) : undefined;
  }

  /** 返回清单原文，供解析和宿主信任摘要使用。 */
  public readManifestText(path: string): string | undefined {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return undefined;
    }
  }

  /** 目录源只需要解析结果。装载器需另外保留原文，不能重新序列化后验信。 */
  public readManifest(path: string): Partial<PluginManifest> {
    return this.parseManifest(this.readManifestText(path));
  }

  /**
   * 容错解析清单：坏 JSON / 非对象 JSON（数组、标量）一律返回空对象。
   *
   * 与 `PluginLoader.readManifest` 同口径（同一实现，避免「读清单」两份容错语义）：
   * 单个坏清单只让**该条目**不可用（调用方跳过并告警），不得让整个源抛错。
   * @param text 清单正文（可为 undefined：文件不存在/不可读）。
   * @returns 清单对象；不可解析时为空对象。
   */
  public parseManifest(text: string | undefined): Partial<PluginManifest> {
    if (text === undefined) {
      return {};
    }
    try {
      const parsed: unknown = JSON.parse(text);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Partial<PluginManifest>)
        : {};
    } catch {
      return {};
    }
  }
}

/** 默认磁盘适配器无缓存，不持有工作区或信任状态。 */
export const pluginFiles = new PluginFiles();
