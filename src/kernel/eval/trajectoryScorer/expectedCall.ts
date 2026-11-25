
/** 参考轨迹中的单次调用（expected 文件形状：`{ calls: [{name, args?}] }`）。 */
export interface ExpectedCall {
  /** 参考工具名。 */
  readonly name: string;
  /** 参考参数（argsMatch=exact 时参与比对；缺省视为 ignore）。 */
  readonly args?: unknown;
}
