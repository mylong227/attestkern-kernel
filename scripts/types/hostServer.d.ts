/**
 * `examples/web/hostServer.mjs` 的模块类型声明（脚本侧门禁需要）。
 *
 * 为什么放在 scripts 下：`examples/**` 是示例产物、不随包发类型声明，而
 * `scripts/webSseSmoke.ts` 必须静态 import 它做端到端冒烟。这里只声明脚本实际用到的
 * 最小调用面（构造 / listen / waitForIdle / close），成员形状与 `hostServer.mjs`
 * 的 JSDoc 契约同源；不复制到 examples，避免越界改动示例目录。
 */
declare module '*hostServer.mjs' {
  /** 示例宿主：内嵌 workbench + 静态 UI。 */
  export class WebDemoHost {
    /**
     * @param options 宿主选项（`port: 0` = 内核分配）。
     */
    constructor(options: { readonly port: number; readonly workspaceRoot?: string });

    /**
     * 启动宿主。
     * @returns 监听信息。
     */
    listen(): Promise<import('../webSseSmoke/hostListenInfo.ts').HostListenInfo>;

    /** 等待在飞任务收尾。 */
    waitForIdle(): Promise<void>;

    /** 关闭宿主（幂等）。 */
    close(): Promise<void>;
  }
}
