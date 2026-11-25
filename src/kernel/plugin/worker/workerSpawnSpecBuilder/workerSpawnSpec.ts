
/** Worker 进程启动参数。 */
export interface WorkerSpawnSpec {
  /** 可执行文件。 */
  readonly bin: string;
  /** argv。 */
  readonly args: string[];
  /** 环境变量。 */
  readonly env: NodeJS.ProcessEnv;
  /** Windows 上是否原样传 argv（仅 cmd 包装路径需要）。 */
  readonly verbatim: boolean;
}
