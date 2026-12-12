/** 启动后台作业的调用期选项。 */
export interface BackgroundJobStartOptions {
  /**
   * 工作目录（缺省/空串回落装配期根）。
   *
   * 子代理复用同一注册表却有自己的 `context.workspaceRoot`；不收 cwd 会让子代理的
   * `shell{background:true}` 在主工作区执行（2026-12-12 CR3）。
   */
  readonly cwd?: string | undefined;
  /**
   * 会话归属（2026-12-12 CR R4/p19-1）：`list/status/output/kill` 只对本会话可见。
   *
   * 生产路径（`ShellTool`）恒传 `context.sessionId`；缺省 `''` 只服务内部/测试形态，
   * 真实会话永远看不到未归属作业。
   */
  readonly sessionId?: string | undefined;
}
