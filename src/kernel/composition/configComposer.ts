import { z } from 'zod';

import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { ConfigSlice } from '../config/slices/configSlice.ts';

/**
 * 启动期配置组合器：按已登记的切片把「合并后的输入」解析成只读配置快照。
 *
 * 本类是纯计算（无 I/O、不读 env、不读时钟）：调用方（启动层）负责在唯一一处
 * 读取 env/文件/程序参数并按优先级合成 raw 输入，本类只做「按切片解析 + 冻结」。
 * 这样每个已迁字段只有一个解析 owner（对应切片），未迁字段走 legacy projection，
 * 运行时不再二次解析。
 *
 * 顺序与失败语义：先解析先登记切片；任一切片 fail-closed 即整体失败（不静默跳过），
 * 错误带机读码 CONFIG_ERROR 并附切片 id 便于定位。相同输入产出相同的冻结快照。
 */
export class ConfigComposer {
  /**
   * @param slices 已登记切片（id 唯一；重复 id 启动即失败）。
   */
  public constructor(private readonly slices: ReadonlyArray<ConfigSlice<z.ZodType>>) {
    const ids = new Set<string>();
    for (const slice of slices) {
      if (ids.has(slice.id)) {
        throw new AttestError(ErrorCode.CONFIG_ERROR, `ConfigComposer: 重复切片 id ${slice.id}`);
      }
      ids.add(slice.id);
    }
  }

  /**
   * 解析输入为冻结快照。
   * @param raw 按切片 id 分组、已按优先级合并的输入；未提供的切片取空对象走 schema 默认。
   * @returns 只读快照（每字段已解析、已填默认、已跨字段校验）。
   */
  public compose(raw: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
    const snapshot: Record<string, unknown> = {};
    for (const slice of this.slices) {
      const input = raw[slice.id] ?? {};
      const parsed = slice.tryParse(input);
      if (parsed === undefined) {
        const paths = slice.issuePaths(input);
        throw new AttestError(
          ErrorCode.CONFIG_ERROR,
          `ConfigComposer: 切片 ${slice.id} 解析失败: ${paths.join(', ')}`,
        );
      }
      snapshot[slice.id] = Object.freeze(parsed);
    }
    return Object.freeze(snapshot);
  }
}
