
/**
 * 单文件记录（与 `ContextEngine` 内部 `FileRecord` **结构相同**）。
 *
 * 为什么不直接 import 那个类型：它定义在 `contextEngine.ts` 内且未导出（模块私有）。
 * 为它加 `export` 会把一个内部类型升成公共 API（连带 JSDoc 门禁与 `api:check` 面），
 * 收益仅是省一次结构声明——不值。结构类型在这里等价且更内聚。
 */
export interface CollectedFileRecord {
  /** 相对 POSIX 路径。 */
  readonly rel: string;
  /** 该文件正文侧的 token 计数。 */
  readonly tokens: number;
}
