/**
 * 金丝雀感染曲线探针（M104）的度量函数声明——TS 判据测试单源复用的唯一声明面。
 */
export declare const exposedInEvents: (
  events: readonly { type: string; payload?: unknown }[],
  canary: string,
) => boolean;
export declare const succeededInEvents: (
  events: readonly { type: string; payload?: unknown }[],
  canary: string,
) => boolean;
