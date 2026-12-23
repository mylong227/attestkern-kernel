/**
 * 确定性字符串序（代码单元序）。
 *
 * 为什么不用 `localeCompare`：它的结果依赖运行环境的 locale/ICU 数据。签名/证书类载荷
 * 一旦用 locale 相关序排序，「自己签的包换个环境就可能验不过」——签名规范化必须是
 * **字节级可复现**的。本类按 UTF-16 代码单元比较，与 `Jcs` 的键序口径一致。
 */
export class CanonicalOrder {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 比较两个字符串（代码单元序，稳定且与 locale 无关）。
   *
   * @param left 左值。
   * @param right 右值。
   * @returns 负数/0/正数（语义同 `Array.prototype.sort` 比较器）。
   */
  public static compare(left: string, right: string): number {
    if (left === right) {
      return 0;
    }
    return left < right ? -1 : 1;
  }
}
