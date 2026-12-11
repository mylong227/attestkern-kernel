import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';

/** A token limit is distinct from the monetary CostBudget limit. */
export class TokenBudgetExceededError extends AttestError {
  public constructor(public readonly limitTokens: number, public readonly spentTokens: number) {
    super(ErrorCode.BUDGET_EXCEEDED, '回合剩余 token 不足以发起模型请求');
  }
}
