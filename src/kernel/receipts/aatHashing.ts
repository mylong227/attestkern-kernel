import { createHash } from 'node:crypto';
import { Jcs } from '../../foundation/jcs.ts';
import type { AatRecord } from '../../contracts/ports/receipts/aat/aatRecord.ts';

/**
 * AAT 链哈希单一真源（从 `AatExporter` 抽出，控制类行数预算）。
 *
 * `AatExporter.build`（写链）与 `AatVerifier.verify`（复核链）必须用同一口径：
 * `SHA-256(JCS(value))`。此前两者都在 `AatExporter` 里，复核器若独立实现一次就是
 * 「第二份手写」；抽成纯静态类后只剩一份实现。
 */
export class AatHashing {
  /** 纯静态类：禁止实例化。 */
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 单条记录的链哈希：`SHA-256(JCS(record))`。
   * @param record AAT 记录。
   * @returns 小写十六进制哈希。
   */
  public static hashOf(record: AatRecord): string {
    return AatHashing.sha256Jcs(record);
  }

  /**
   * 记录数组的会话哈希：`SHA-256(JCS(records))`。
   * @param records AAT 记录数组。
   * @returns 小写十六进制哈希。
   */
  public static hashOfRecords(records: readonly AatRecord[]): string {
    return AatHashing.sha256Jcs(records);
  }

  /**
   * 任意值的 JCS 规范化哈希（投影期的 parameters_hash / response_hash 复用）。
   * @param value 待哈希值（JSON 合法值域）。
   * @returns 小写十六进制哈希。
   */
  public static sha256Jcs(value: unknown): string {
    return createHash('sha256').update(Jcs.serialize(value), 'utf8').digest('hex');
  }
}
