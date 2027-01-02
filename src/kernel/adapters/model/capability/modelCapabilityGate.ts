import { AttestError, ErrorCode } from '../../../../contracts/errors/attestError.ts';
import type { ModelCapabilityAxis } from '../../../../contracts/ports/model/capability/modelCapabilityAxis.ts';
import type { ModelCapabilityCell } from '../../../../contracts/ports/model/capability/modelCapabilityCell.ts';
import type { ModelCapabilityKey } from '../../../../contracts/ports/model/capability/modelCapabilityKey.ts';
import type { ModelCapabilityRow } from '../../../../contracts/ports/model/capability/modelCapabilityRow.ts';
import type { ModelOutput } from '../../../../contracts/ports/model/modelOutput.ts';
import type { ModelPort } from '../../../../contracts/ports/model/modelPort.ts';
import type { ModelRequest } from '../../../../contracts/ports/model/modelRequest.ts';
import type { StreamCallbacks } from '../../../../contracts/ports/model/streamCallbacks.ts';
import { ModelPreflightError } from '../modelPreflightError.ts';
import { ModelCapabilityExplainer } from './modelCapabilityExplainer.ts';
import type { ModelCapabilityMatrix } from './modelCapabilityMatrix.ts';
import { ModelRequirementAxes } from './modelRequirementAxes.ts';

/**
 * 派发前能力门禁（EX-01 步骤 4）：包在具体适配器外面，两条构造路径（路由条目、SDK 快捷串）都经过它。
 *
 * 请求需要的轴若对该模型**已知不支持**，派发前即拒绝，并说明所选模型、缺哪项、可选修复方式。
 * `unknown` 不阻断（没有证据不等于缺失），但保持在行里如实露出。读取能力只查矩阵，不触发探测。
 */
export class ModelCapabilityGate implements ModelPort {
  public readonly name: string;
  /** 该模型的矩阵行（含部署方声明），供 capabilities 投影与诊断读取。 */
  public readonly row: ModelCapabilityRow;
  /** Gemini 的计费型号 / 资源名透传（BudgetedModel 按它查价）。 */
  public readonly billingModel?: string;
  public readonly billingResource?: string;
  /** 只在底层适配器提供流式时存在（路由按「有没有 stream」判定流式能力）。 */
  public readonly stream?: (request: ModelRequest, callbacks: StreamCallbacks) => Promise<ModelOutput>;

  private readonly inner: ModelPort;

  /** 被包裹的具体适配器（只读诊断面，便于确认实际构造的协议适配器）。 */
  public get adapter(): ModelPort {
    return this.inner;
  }

  public constructor(
    inner: ModelPort,
    key: ModelCapabilityKey,
    matrix: ModelCapabilityMatrix,
    declared: readonly ModelCapabilityAxis[] = [],
  ) {
    this.inner = inner;
    this.name = inner.name;
    this.row = ModelCapabilityGate.effective(matrix.row(key), declared);
    const billable = inner as ModelPort & { readonly billingModel?: string; readonly billingResource?: string };
    if (typeof billable.billingModel === 'string') this.billingModel = billable.billingModel;
    if (typeof billable.billingResource === 'string') this.billingResource = billable.billingResource;
    if (inner.stream !== undefined) {
      const stream = inner.stream.bind(inner);
      this.stream = async (request, callbacks) => {
        this.check(request);
        return stream(request, callbacks);
      };
    }
  }

  /** 拒绝以异步形式上抛（与端口其它失败一致，调用方的 `.catch` 必须能接住）。 */
  public async generate(request: ModelRequest): Promise<ModelOutput> {
    this.check(request);
    return this.inner.generate(request);
  }

  private check(request: Pick<ModelRequest, 'tools' | 'messages' | 'responseFormat'>): void {
    const missing = ModelCapabilityExplainer.missing(this.row, ModelRequirementAxes.of(request));
    if (missing.length > 0) {
      // 未进入传输：预算层与熔断器都按「未派发」处理（attempts = 0，不挂账、不计失败），保留领域错误码。
      throw new ModelPreflightError(new AttestError(ErrorCode.NOT_SUPPORTED, ModelCapabilityExplainer.describe(this.row.key, missing)));
    }
  }

  /** 部署方声明只填补 `unknown`：不覆盖已知不支持，也不冒充验证。 */
  public static effective(row: ModelCapabilityRow, declared: readonly ModelCapabilityAxis[]): ModelCapabilityRow {
    if (declared.length === 0) return row;
    const cells = { ...row.cells };
    for (const axis of declared) {
      if (cells[axis].status === 'unknown') {
        const cell: ModelCapabilityCell = { status: 'declared', note: '路由条目 capabilities / maxContextTokens 声明，未经本仓验证' };
        cells[axis] = cell;
      }
    }
    return Object.freeze({ key: row.key, cells: Object.freeze(cells) });
  }
}
