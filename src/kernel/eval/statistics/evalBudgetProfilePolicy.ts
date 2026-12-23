import type { EvalBudgetProfile } from '../../../contracts/ports/eval/evalBudgetProfile.ts';
import type { EvalBudgetProblemCode } from '../../../contracts/ports/eval/evalBudgetProblemCode.ts';
import type { EvalBudgetRequest } from '../../../contracts/ports/eval/evalBudgetRequest.ts';
import type { EvalBudgetVerdict } from '../../../contracts/ports/eval/evalBudgetVerdict.ts';
import { Shape } from '../../../foundation/shape/shape.ts';

/**
 * 多模型 k≥5 评测预算准入策略（B+ 方案 P2，触发条件：模型评测凭据与预算获批）。
 *
 * 这是评测 2.0 统计门禁（{@link EvalReleaseGate}）之前的**档位准入**：内核不运行模型、
 * 不伪造评测结果，只按不可信请求判定「能否进入发布前多模型评测」。铁律——**档位只降不升**：
 *  - smoke（日常单模型冒烟）：形状合法即放行到 smoke，永不获得 release 准入；
 *  - release：必须模型数≥2、k≥5、凭据获批、预算获批、花费不超预算、held-out 摘要与公开集
 *    分离且合法、容器摘要合法；任一不满足即降为 smoke，`releaseEligible=false`；
 *  - 未知档位归一为 smoke；k 非正整数归一为 1；null/非对象等脏输入 fail-closed，不抛裸异常。
 *
 * 统计强度（pass@k/pass^k、配对显著性、FDR）仍由 `EvalReleaseGate` 负责，本策略不重写。
 */
export class EvalBudgetProfilePolicy {
  /** 纯静态类：禁止实例化。 */
  /* v8 ignore next */
  private constructor() {}

  /** 发布前档所需最少去重模型数。 */
  public static readonly MIN_RELEASE_MODELS = 2;
  /** 发布前档所需最小 k（对齐 `EvalGateOptions.k` 缺省 5）。 */
  public static readonly MIN_RELEASE_K = 5;

  public static readonly HASH_SHAPE = Shape.matching(/^[a-f0-9]{64}$/u);
  public static readonly MODEL_ID = Shape.matching(/\S/u);

  public static modelCount(ids: readonly string[]): number {
    return new Set(ids.map((id) => id.trim())).size;
  }

  /** 按档位准入请求；非法输入一律归一为最保守的 smoke。 */
  public static evaluate(input: unknown): EvalBudgetVerdict {
    const reasons: EvalBudgetProblemCode[] = [];
    const request = Shape.isObject(input) ? input as Partial<EvalBudgetRequest> : undefined;
    if (request === undefined) reasons.push('INVALID_INPUT');

    const requested = EvalBudgetProfilePolicy.normalizeProfile(request?.profile, reasons);
    const k = EvalBudgetProfilePolicy.normalizeK(request?.k, reasons);
    const ids = Array.isArray(request?.modelIds) ? [...request.modelIds] : undefined;
    const validIds = Shape.arrayOf(EvalBudgetProfilePolicy.MODEL_ID)(ids);
    const modelCount = validIds ? EvalBudgetProfilePolicy.modelCount(ids) : 0;
    const { costUsd, budgetUsd, containerDigest,
      publicDatasetDigest: publicDigest, heldOutDatasetDigest: heldOutDigest } = request ?? {};

    if (request !== undefined && (!validIds || !EvalBudgetProfilePolicy.HASH_SHAPE(publicDigest) ||
        !Shape.isNumber(costUsd) || costUsd < 0 ||
        !Shape.isNumber(budgetUsd) || budgetUsd < 0)) {
      reasons.push('INVALID_INPUT');
    }
    if (Shape.isNumber(costUsd) && Shape.isNumber(budgetUsd) && costUsd > budgetUsd) {
      reasons.push('COST_BUDGET_EXCEEDED');
    }
    if (!EvalBudgetProfilePolicy.HASH_SHAPE(containerDigest)) reasons.push('INVALID_CONTAINER_DIGEST');
    if (!EvalBudgetProfilePolicy.HASH_SHAPE(heldOutDigest) || heldOutDigest === publicDigest) {
      reasons.push('HELD_OUT_INVALID');
    }

    if (requested === 'release') {
      if (modelCount < EvalBudgetProfilePolicy.MIN_RELEASE_MODELS) reasons.push('SINGLE_MODEL');
      if (k < EvalBudgetProfilePolicy.MIN_RELEASE_K) reasons.push('K_BELOW_FIVE');
      if (request?.credentialsApproved !== true) reasons.push('CREDENTIALS_NOT_APPROVED');
      if (request?.budgetApproved !== true) reasons.push('BUDGET_NOT_APPROVED');
    }

    const releaseEligible = requested === 'release' && reasons.length === 0;
    const granted = releaseEligible ? 'release' : 'smoke';
    return { requested, granted, releaseEligible, modelCount, k, reasons };
  }

  /** 请求档位归一：未知值归 smoke 并标注。 */
  private static normalizeProfile(value: unknown, reasons: EvalBudgetProblemCode[]): EvalBudgetProfile {
    if (value === 'smoke' || value === 'release') return value;
    if (value !== undefined) reasons.push('UNKNOWN_PROFILE');
    return 'smoke';
  }

  /** k 归一：正整数保留，否则 1 并标注。 */
  private static normalizeK(value: unknown, reasons: EvalBudgetProblemCode[]): number {
    if (Shape.isInteger(value) && value >= 1) return value;
    if (value !== undefined) reasons.push('INVALID_K');
    return 1;
  }

}
