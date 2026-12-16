/** AuthZEN 请求中的资源（动作施加的对象）。 */
export interface AuthZenResource {
  /** 资源类型（如 `tool` / `file` / `session`）。 */
  readonly type: string;
  /** 资源标识；新建对象无 id 时为空串，不省略。 */
  readonly id: string;
  /** 资源属性（路径、敏感度、归属等判定所需投影）。 */
  readonly attributes?: Readonly<Record<string, string | number | boolean | readonly string[]>> | undefined;
}
