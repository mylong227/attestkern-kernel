
/** 跨递归共享的解析预算（可变计数器；一次解析调用内有效）。 */
export interface DerParseBudget {
  nodes: number;
}
