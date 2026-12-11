import { execFileSync, spawn } from "node:child_process";

/**
 * 注入缝（**仅供判据**）：三个键全部可选，缺省即本文件原本的 `process.platform` /
 * `process.kill` / `execFileSync` / `spawn`，故不传 `opts` 时行为逐字不变。
 *
 * 只留这一个缝，是为了让「分平台回退分支」在本机（win32）也可判真伪：
 * 没有它，POSIX 组杀与 EPERM/ESRCH 回退只能靠读代码相信。
 */
export interface ProcessTreeKillerOptions {
  /** 平台标识（缺省 `process.platform`）。 */
  readonly platform?: string;
  /** 单进程/进程组终止实现（缺省 `process.kill`）。 */
  readonly kill?: (pid: number, signal: NodeJS.Signals | number) => boolean;
  /** 同步执行器（缺省 `execFileSync`），仅 Windows `killPid` 分支使用。 */
  readonly exec?: typeof execFileSync;
  /** 异步 spawn（缺省 `spawn`），仅 Windows `kill` 分支使用。 */
  readonly spawn?: typeof spawn;
}
