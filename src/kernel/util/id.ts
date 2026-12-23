import type { HostIds } from '../../contracts/ports/host/hostIds.ts';

/**
 * Id —— 由本文件原顶层函数归并而来（每个方法对应一个原函数，语义与签名逐字保留）。
 */
export class Id {
  /** 生成带时间戳前缀的短 ID。 */
  public static id(prefix = 'evt'): string {
    counter += 1;
    return `${prefix}_${Date.now().toString(36)}_${counter.toString(36)}`;
  }
}

let counter = 0;

/** 单个进程内事件与会话共用编号序列。 */
export const hostIds: HostIds = { next: (prefix) => Id.id(prefix) };
