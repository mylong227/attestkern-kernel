
/** 一条 serve 实例记录（自描述：足以让人判断"这是谁、什么时候、在哪儿"）。 */
export interface ServeInstanceRecord {
  /** 进程 PID。 */
  readonly pid: number;
  /** 绑定地址（如 `127.0.0.1`）。 */
  readonly host: string;
  /** 监听端口。 */
  readonly port: number;
  /** 启动时刻（ISO 8601）。 */
  readonly startedAt: string;
  /** 工作区根（排障时最想知道的一项）。 */
  readonly workspace: string;
  /** 程序版本。 */
  readonly version: string;
}
