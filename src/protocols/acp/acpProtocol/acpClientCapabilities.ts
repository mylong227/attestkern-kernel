
/** Client 能力（本端只读其子集，未知字段忽略）。 */
export interface AcpClientCapabilities {
  /** 文件系统能力（Agent 可反向调用 fs/*）。 */
  readonly fs?: {
    readonly readTextFile?: boolean;
    readonly writeTextFile?: boolean;
  };
  /** 是否支持全部 terminal/* 方法。 */
  readonly terminal?: boolean;
  /**
   * 结构化提问能力（ACP v1 elicitation）。只有 `form` 显式存在且非 null 才表示
   * 客户端能渲染表单；缺省表示不支持。
   */
  readonly elicitation?: {
    readonly form?: unknown;
    readonly url?: unknown;
  };
  /** 前向兼容：未知能力键原样保留。 */
  readonly [key: string]: unknown;
}
