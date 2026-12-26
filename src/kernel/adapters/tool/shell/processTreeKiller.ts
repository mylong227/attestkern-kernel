/**
 * 子进程**树**终止（超时 / 输出超限 / 会话取消三条路径共用）。
 *
 * 为什么需要它（审计 §1.7）：此前终止只调 `child.kill('SIGKILL')`，杀掉的是**直接子进程**——
 * 也就是 shell 解释器本身（`cmd.exe` / `sh`）。而命令真正的载荷（`npm test` → `node`，
 * 或 `cmd /c a && b` 的第二个命令）是它的**子进程**：在 Windows 上 `TerminateProcess` 不会连带
 * 后代，于是「已超时/已取消」的回合背后仍有一棵进程树在跑（占 CPU、占文件锁、可能继续改工作区）。
 *
 * 分平台策略：
 * - **Windows**：`taskkill /PID <pid> /T /F` 能连带整棵树；它不是系统必备之外的依赖，
 *   失败（权限不足 / 进程已退出）时**回退**到 `child.kill('SIGKILL')`——尽力而为但不假装成功。
 * - **POSIX**：直接子进程一般是会话组长（我们以 `spawn` 默认形态启动 shell），
 *   故先试 `process.kill(-pid, 'SIGKILL')` 杀**进程组**，失败再回退单进程 kill。
 *
 * 失败一律**不抛错**：终止属收尾路径，让它把已经拿到的结果毁掉是本末倒置
 * （与 `ChromeProcess.kill` 的既有取舍一致）。
 */

import type { ChildProcess } from 'node:child_process';
import { execFileSync, spawn } from 'node:child_process';
import { log } from '../../../util/api/logging.ts';
import type { ProcessTreeKillerOptions } from "./processTreeKiller/processTreeKillerOptions.ts";
export type { ProcessTreeKillerOptions } from "./processTreeKiller/processTreeKillerOptions.ts";

/** 子进程树终止器。 */
export class ProcessTreeKiller {
  /** 同步 taskkill 的上限（毫秒）：超时即放弃（进程可能已退出）。 */
  private readonly taskkillTimeoutMs = 5_000;
  private readonly system: Required<ProcessTreeKillerOptions>;

  public constructor(options: ProcessTreeKillerOptions = {}) {
    this.system = Object.freeze({
      platform: options.platform ?? process.platform,
      kill: options.kill ?? process.kill,
      exec: options.exec ?? execFileSync,
      spawn: options.spawn ?? spawn,
    });
  }

  /**
   * 终止一棵进程树（幂等；进程已退出或权限不足时静默回退）。
   * @param child 待终止的子进程（其 `pid` 可能已回收/为空）。
   * @returns 无返回值。
   */
  public kill(child: Pick<ChildProcess, 'pid' | 'kill'>): void {
    const pid = child.pid;
    if (pid === undefined) {
      this.fallbackKill(child);
    } else if (this.system.platform === 'win32') {
      this.killTreeWindows(pid, child);
    } else {
      this.killGroup(pid, child);
    }
  }

  /**
   * 按 **pid** 终止一棵进程树（不需要 `ChildProcess` 句柄的场景，如 detached 后台作业）。
   *
   * 与 {@link ProcessTreeKiller.kill} 同一分平台策略；只持有 pid 的调用方（后台作业注册表）
   * 原先用 `process.kill(pid,'SIGTERM')` —— Windows 上那只终结外壳，真正的载荷树会继续跑。
   * @param pid 目标进程 pid。
   * @returns 无返回值（失败静默，与 `kill` 同一取舍）。
   */
  public killPid(pid: number): void {
    if (this.system.platform === 'win32') {
      try {
        // **同步**执行：`kill` 的调用方（后台作业注册表）紧接着就可能清理工作目录/日志文件，
        // 异步 taskkill 会让「已开启的子进程句柄」多存活一小段时间 ⇒ 调用方 `rmdir` 撞 EBUSY。
        // 终止属收尾路径，阻塞几十毫秒可接受，换来的是「kill 返回即已死」的可依赖语义。
        this.system.exec('taskkill', ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          timeout: this.taskkillTimeoutMs,
        });
      } catch (error) {
        log.debug('shell.killTree.taskkillPidFailed', { pid, error: String(error) });
      }
      return;
    }
    this.killGroup(pid);
  }

  /** POSIX 先终止整个进程组。失败时优先使用已有句柄，只有 pid 的调用方仍按单进程回退。 */
  private killGroup(pid: number, child?: Pick<ChildProcess, 'pid' | 'kill'>): void {
    try {
      this.system.kill(-pid, 'SIGKILL');
    } catch (error) {
      if (child !== undefined) {
        log.debug('shell.killTree.groupFailed', { pid, error: String(error) });
        this.fallbackKill(child);
        return;
      }
      try {
        this.system.kill(pid, 'SIGKILL');
      } catch {
        /* 已退出 */
      }
    }
  }

  /**
   * Windows：`taskkill /T /F` 连带后代；失败回退单进程 kill。
   * @param pid 直接子进程 pid。
   * @param child 子进程句柄（回退用）。
   * @returns 无返回值。
   */
  private killTreeWindows(pid: number, child: Pick<ChildProcess, 'pid' | 'kill'>): void {
    try {
      const killer = this.system.spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('error', () => this.fallbackKill(child));
      // 2026-11-12 审计 P2（M52）：非零退出（权限不足/PID 复用错配）同样要回退 SIGKILL——
      // 只挂 error 事件会让「taskkill 跑了但没杀掉」的进程树存活。
      killer.on('exit', (code: number | null) => {
        if (code !== 0) this.fallbackKill(child);
      });
    } catch (error) {
      log.debug('shell.killTree.taskkillThrew', { pid, error: String(error) });
      this.fallbackKill(child);
    }
  }

  /**
   * 回退：只杀直接子进程（尽力而为）。
   * @param child 子进程句柄。
   * @returns 无返回值。
   */
  private fallbackKill(child: Pick<ChildProcess, 'pid' | 'kill'>): void {
    try {
      child.kill('SIGKILL');
    } catch {
      /* 已退出 */
    }
  }
}


export const processTreeKiller = Object.freeze(new ProcessTreeKiller());
