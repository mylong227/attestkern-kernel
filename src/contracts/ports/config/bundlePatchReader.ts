/**
 * Bundle 补丁层读取端口（跨模块稳定契约）。
 *
 * 真实实现由组合根/适配层持有（涉 fs），测试用 fake 注入以支持失败/隔离场景。
 * 读取失败（目录不存在/权限/解析前）由实现按 warn-and-skip 语义返回空数组，绝不 brick 配置。
 */
import type { BundlePatchFile } from './bundlePatchFile.ts';

/** 读取工作区 bundle 补丁目录下的全部 JSON 补丁文件。 */
export interface BundlePatchReader {
  /**
   * @param workspaceDir 工作区根目录。
   * @returns 已读出的补丁文件（已排序、已去 BOM）；目录不存在或不可读时为空数组。
   */
  read(workspaceDir: string): readonly BundlePatchFile[];
}
