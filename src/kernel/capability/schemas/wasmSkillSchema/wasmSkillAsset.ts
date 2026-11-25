
/** wasm 技能资产体。 */
export interface WasmSkillAsset {
  /** 技能名（进注册表，唯一）。 */
  readonly name: string;
  /** 人类可读描述。 */
  readonly description: string;
  /** wasm 模块字节（base64；`Uint8Array` 不适合 JSON 往返）。 */
  readonly moduleBase64: string;
  /** C-ABI 入口导出名（缺省 `process`）。 */
  readonly entry?: string | undefined;
  /** 传给入口的字符串入参（缺省 `{"method":"ping"}`；冒烟与运行时共用这一份）。 */
  readonly input?: string | undefined;
  /** 执行预算（fuel；本档解释为"须显式声明预算"，真实生效量是运行时的超时）。 */
  readonly fuel?: number | undefined;
}
