/**
 * {@link HostResumeGate} 缺省实现（阶段3步骤3.4-c3-g）。
 *
 * 独立客户端（不经组合根）没有内核写入的恢复现场：`currentTool()` 恒为 undefined，
 * 使 MRTR 桥走「宿主回答器」分支而非内核挂起恢复。与真实实现在无恢复上下文时行为一致，
 * 不是安全绕过（有现场时组合根必注入真实门面）。
 */
import type { HostResumeGate } from './hostResumeGate.ts';

/** 无恢复现场的宿主门面（缺省）。 */
export class NoopHostResumeGate implements HostResumeGate {
  public currentTool(): undefined {
    return undefined;
  }
}
