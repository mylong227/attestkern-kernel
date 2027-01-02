import { AttestError, ErrorCode } from '../../../../contracts/errors/attestError.ts';
import type { ModelAdapterId } from '../../../../contracts/ports/model/modelAdapterId/modelAdapterId.ts';
import { MODEL_CAPABILITY_AXES } from '../../../../contracts/ports/model/capability/modelCapabilityAxis.ts';
import type { ModelCapabilityAxis } from '../../../../contracts/ports/model/capability/modelCapabilityAxis.ts';
import type { ModelCapabilityCell } from '../../../../contracts/ports/model/capability/modelCapabilityCell.ts';
import type { ModelCapabilityKey } from '../../../../contracts/ports/model/capability/modelCapabilityKey.ts';
import type { ModelCapabilityRecord } from '../../../../contracts/ports/model/capability/modelCapabilityRecord.ts';
import type { ModelCapabilityRow } from '../../../../contracts/ports/model/capability/modelCapabilityRow.ts';
import { MODEL_CAPABILITY_STATUSES } from '../../../../contracts/ports/model/capability/modelCapabilityStatus.ts';
import { MODEL_CODEC_CAPABILITIES } from './modelCodecCapabilities.ts';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const UNKNOWN: ModelCapabilityCell = Object.freeze({ status: 'unknown' });
const VERIFIED_STATUSES: ReadonlySet<string> = new Set(['controlled-pass', 'real-verified']);

const recordKey = (record: ModelCapabilityRecord): string =>
  JSON.stringify([record.adapter, record.endpoint, record.provider ?? null, record.model]);

/**
 * 能力矩阵（EX-01）：把编解码器基线与模型版本级证据记录解析成可核对的行。
 *
 * 不可变——`with` 返回新实例。构造期校验每条记录：带「通过」状态的格缺证据即拒绝（fail-closed），
 * 「声明 / 未知」不得附带证据。读取只投影已知证据，**绝不触发探测**。
 */
export class ModelCapabilityMatrix {
  private readonly entries: readonly ModelCapabilityRecord[];

  public constructor(records: readonly ModelCapabilityRecord[] = []) {
    this.entries = Object.freeze([...records]);
    for (const record of this.entries) ModelCapabilityMatrix.validated(record);
  }

  /** 登记一条模型版本级证据，返回新矩阵（同一格后登记的覆盖先登记的）。 */
  public with(record: ModelCapabilityRecord): ModelCapabilityMatrix {
    return new ModelCapabilityMatrix([...this.entries, record]);
  }

  /** 已登记的模型版本级记录。 */
  public registered(): readonly ModelCapabilityRecord[] {
    return this.entries;
  }

  /**
   * 解析一行。编解码器 `unsupported` 压过一切（编解码器承载不了，任何模型记录都救不回来）；
   * 否则取该模型版本的记录；没有记录即 `unknown`——同协议其它模型的证据不会填补到这里。
   * @param key 联合标识。
   * @returns 每个轴都有一格的行。
   */
  public row(key: ModelCapabilityKey): ModelCapabilityRow {
    const frozen = Object.freeze({ ...key }) as ModelCapabilityKey;
    const codec = MODEL_CODEC_CAPABILITIES[key.adapter as ModelAdapterId];
    const own = this.entries.filter((record) => ModelCapabilityMatrix.matches(record, frozen));
    const cells = {} as Record<ModelCapabilityAxis, ModelCapabilityCell>;
    for (const axis of MODEL_CAPABILITY_AXES) {
      cells[axis] = ModelCapabilityMatrix.resolve(axis, codec?.cells[axis], own);
    }
    return Object.freeze({ key: frozen, cells: Object.freeze(cells) });
  }

  /** 内置编解码器的基线行：直接给编解码器层的格（受控通过 / 不支持），不经模型级解析；扩展适配器没有基线，全轴 `unknown`。 */
  public codecRow(adapter: string): ModelCapabilityRow {
    const codec = MODEL_CODEC_CAPABILITIES[adapter as ModelAdapterId];
    const cells = {} as Record<ModelCapabilityAxis, ModelCapabilityCell>;
    for (const axis of MODEL_CAPABILITY_AXES) cells[axis] = codec?.cells[axis] ?? UNKNOWN;
    return Object.freeze({
      key: Object.freeze({ adapter, endpoint: codec?.endpoint ?? adapter, model: '*' }) as ModelCapabilityKey,
      cells: Object.freeze(cells),
    });
  }

  private static matches(record: ModelCapabilityRecord, key: ModelCapabilityKey): boolean {
    return record.adapter === key.adapter
      && record.endpoint === key.endpoint
      && (record.model === key.model || record.model === '*')
      && (record.provider === undefined || record.provider === key.provider);
  }

  private static resolve(
    axis: ModelCapabilityAxis,
    codec: ModelCapabilityCell | undefined,
    own: readonly ModelCapabilityRecord[],
  ): ModelCapabilityCell {
    const declared = [...own].reverse().find((record) => record.cells[axis] !== undefined)?.cells[axis];
    if (codec?.status === 'unsupported') return codec;
    if (declared !== undefined) return declared;
    if (codec?.status === 'controlled-pass') {
      return { status: 'unknown', note: '编解码器层受控测试通过；该模型版本无证据' };
    }
    return UNKNOWN;
  }

  private static validated(record: ModelCapabilityRecord): void {
    if (typeof record.adapter !== 'string' || record.adapter.trim() === ''
      || typeof record.endpoint !== 'string' || record.endpoint.trim() === ''
      || typeof record.model !== 'string' || record.model.trim() === '') {
      throw new AttestError(ErrorCode.CONFIG_ERROR, `能力记录的 adapter / endpoint / model 必须是非空字符串：${recordKey(record)}`);
    }
    if (record.model === '*' && record.adapter !== 'mock') {
      throw new AttestError(ErrorCode.CONFIG_ERROR, `只有演示适配器允许通配模型版本，不得把同协议所有模型标为同一能力：${recordKey(record)}`);
    }
    for (const [axis, cell] of Object.entries(record.cells)) {
      if (!MODEL_CAPABILITY_AXES.includes(axis as ModelCapabilityAxis)) {
        throw new AttestError(ErrorCode.CONFIG_ERROR, `能力记录出现未知轴 "${axis}"：${recordKey(record)}`);
      }
      ModelCapabilityMatrix.validatedCell(cell, `${recordKey(record)} ${axis}`);
    }
  }

  private static validatedCell(cell: ModelCapabilityCell, where: string): void {
    if (cell === null || typeof cell !== 'object' || !MODEL_CAPABILITY_STATUSES.includes(cell.status)) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, `能力格状态非法（${where}）：${String(cell?.status)}`);
    }
    const evidence = cell.evidence;
    if (VERIFIED_STATUSES.has(cell.status)) {
      if (evidence === undefined || typeof evidence.test !== 'string' || evidence.test.trim() === ''
        || typeof evidence.at !== 'string' || !ISO_DATE.test(evidence.at)) {
        throw new AttestError(ErrorCode.CONFIG_ERROR, `能力格 "${cell.status}" 必须带用例标识与 ISO 日期证据（${where}）`);
      }
      return;
    }
    if (evidence !== undefined) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, `能力格 "${cell.status}" 不得附带证据——声明不是验证（${where}）`);
    }
  }
}
