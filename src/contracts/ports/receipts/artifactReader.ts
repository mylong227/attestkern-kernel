/**
 * 审计工件读取端口（跨模块稳定契约）。
 *
 * 把 `AuditPacks.verifyFile` 的文件系统边界抽象为可替换端口：真实实现由组合根/适配层
 * 持有（涉 fs），测试用 fake 注入以支持缺文件/读错/隔离场景。端口只暴露复核所需的最小
 * 能力——存在性判定 + 逐行回调，不泄漏任何 fs 句柄。
 */
export interface ArtifactReader {
  /**
   * 判定工件路径是否存在（对应 `existsSync`）。
   * @param path 工件路径。
   * @returns 存在时为 true。
   */
  exists(path: string): boolean;
  /**
   * 逐行读取 JSONL 工件（对应 `JsonlLines.forEach`，含单行字节上限与流式解码）。
   * @param path 工件路径。
   * @param onLine 每行回调；实现须保证异常原样穿透，供调用方转 MALFORMED_PACK。
   */
  forEachLine(path: string, onLine: (line: string) => void): void;
}
