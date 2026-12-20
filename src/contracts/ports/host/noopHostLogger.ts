/**
 * {@link HostLogger} 缺省实现（阶段3步骤3.4-c3-g）。
 *
 * 独立客户端（不经组合根）不写结构化日志：所有级别 no-op，trace 相关查询返回 undefined。
 * 用于组合根之外直接构造 connector/adapter 的测试夹具与嵌入方，保持零破坏。
 */
import type { HostLogger } from './hostLogger.ts';

/** 不写日志的宿主门面（缺省）。 */
export class NoopHostLogger implements HostLogger {
  public debug(_msg: string, _fields?: Record<string, unknown>): void {}
  public info(_msg: string, _fields?: Record<string, unknown>): void {}
  public warn(_msg: string, _fields?: Record<string, unknown>): void {}
  public error(_msg: string, _fields?: Record<string, unknown>): void {}
  public currentTrace(): undefined {
    return undefined;
  }
  public nextTraceId(provided?: string | undefined): string {
    return provided ?? '';
  }
  public withTrace<T>(_traceId: string | undefined, fn: () => T): T {
    return fn();
  }
}
