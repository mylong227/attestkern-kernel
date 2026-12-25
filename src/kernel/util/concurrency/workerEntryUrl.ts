
/**
 * Worker 线程入口解析器：同目录对应产物。
 *
 * 调用模块在源码态以 .ts 执行、在编译态以 .js 执行；入口紧随调用模块，因此按调用模块
 * 的扩展名选择同扩展名入口，无需在纯路径规则中探测文件系统。解析结果不保证存在，
 * 入口缺失仍由 Worker 创建失败暴露。
 */
export class WorkerEntryUrl {
  /**
   * 解析与 fromModuleUrl 同目录的 worker 入口。
   * @param fromModuleUrl 调用方模块的 import.meta.url
   * @param baseName 入口文件名（不含扩展名）
   * @returns 对应产物 URL
   */
  public static resolve(fromModuleUrl: string, baseName: string): URL {
    const extension = fromModuleUrl.endsWith('.ts') ? '.ts' : '.js';
    return new URL('./' + baseName + extension, fromModuleUrl);
  }
}
