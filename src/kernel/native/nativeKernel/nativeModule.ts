
/**
 * @beta
 * 原生内核不可用（.node 未构建或加载失败）——fail-closed，调用即抛。
 */

/** N-API 插件暴露的最小面。 */
export interface NativeModule {
  call: (json: string) => string;
}
