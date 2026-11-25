
/** 沙箱腿结论（由调用方按注入的 `IsolationPort` 产出，本模块只消费结论）。 */
export interface SandboxLegVerdict {
  /** 声明入口是否在受限环境里跑通。 */
  readonly ran: boolean;
  /** 判定层级（如 `in-process` / `os-sandbox`）；缺省表示未执行。 */
  readonly level?: string | undefined;
  /** 实际执行的入口（包内相对路径）。**必须报出来**，否则"跑通了哪个文件"无从复核。 */
  readonly entry?: string | undefined;
  /**
   * 是否处于**最小权限模式**：沙箱刻意不提供 `require` 等宿主能力（正确的默认），
   * 于是"声明了起进程/出网"的包**必然**在动态验证阶段失败——这不是包的缺陷，而是**验证能力边界**。
   *
   * 语义：`ran:false && minimalAuthority:true` ⇒ 动态验证**不完整**（既非通过、也非包的问题），
   * 评级**封顶 B**（受限运行），绝不放行到 A。
   */
  readonly minimalAuthority?: boolean | undefined;
  /** 失败原因（`ran:false` 时给出，必须可读）。 */
  readonly reason?: string | undefined;
}
