/**
 * serve 绑定端口后登记进程，便于健康检查不可用时追查上一次启动的实例。
 * 端口互斥由操作系统保证。登记不加锁，也不会终止任何进程。
 * 临时端口可能不再复用，MaintenanceRunner 因此按目录清扫残留记录。
 */
import { serveInstanceRegistry } from './serveInstanceRegistry.ts';
import type { ServeInstanceRecord } from "./serveInstance/serveInstanceRecord.ts";
export type { ServeInstanceRecord } from "./serveInstance/serveInstanceRecord.ts";

/** 对外保留已发布的静态调用方式，登记文件由当前进程的 ServeInstanceRegistry 管理。 */
export class ServeInstance {
  // 公开静态入口没有实例构造路径。
  /* v8 ignore next */
  private constructor() {}

  /** 用户级登记目录，与 daemon.pid 同属 AttestHome。 */
  public static dirOf(home?: string): string {
    return serveInstanceRegistry.dirOf(home);
  }

  /** 每个端口使用独立的登记路径。 */
  public static pathFor(port: number, home?: string): string {
    return serveInstanceRegistry.pathFor(port, home);
  }

  /** 绑定成功后原子写入，返回实际路径。 */
  public static announce(record: ServeInstanceRecord, path?: string): string {
    return serveInstanceRegistry.announce(record, path);
  }

  /** 记录缺失、格式损坏或身份无效时返回 null。 */
  public static read(path: string): ServeInstanceRecord | null {
    return serveInstanceRegistry.read(path);
  }

  /** 默认用信号 0 探测，权限不足（EPERM）仍算存活。 */
  public static isAlive(pid: number, probe?: (pid: number) => void): boolean {
    return serveInstanceRegistry.isAlive(pid, probe);
  }

  /** 退出时仅删除当前 PID 的登记，返回是否已删除。 */
  public static retire(path: string): boolean {
    return serveInstanceRegistry.retire(path);
  }

  /** 保留存活进程的登记，返回清理结果与原记录。 */
  public static sweep(
    path: string,
    aliveFn?: (pid: number) => boolean,
  ): { readonly swept: boolean; readonly record: ServeInstanceRecord | null } {
    return serveInstanceRegistry.sweep(path, aliveFn);
  }

  /** 遍历所有端口，清理陈旧或损坏的登记。dryRun 仅报告可识别的死进程记录。 */
  public static sweepAll(
    home?: string,
    aliveFn?: (pid: number) => boolean,
    dryRun?: boolean,
  ): readonly ServeInstanceRecord[] {
    return serveInstanceRegistry.sweepAll(home, aliveFn, dryRun);
  }

  /** 输出已知的进程、启动时间、工作区与登记文件。 */
  public static describe(record: ServeInstanceRecord): string {
    const parts = [`pid=${String(record.pid)}`];
    if (record.startedAt !== '') {
      parts.push(`启动于 ${record.startedAt}`);
    }
    if (record.workspace !== '') {
      parts.push(`工作区 ${record.workspace}`);
    }
    parts.push(`记录文件 serve-${String(record.port)}.pid`);
    return parts.join(' ');
  }
}
