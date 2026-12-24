import type { ModelPort } from '../../../contracts/ports/model/model.ts';
import { CircuitBreaker, type CircuitBreakerOptions } from '../../util/api/resilience.ts';
import { RetryingModel, type RetryPolicy } from './retryingModel.ts';
import { CircuitBreakingModel } from './circuitBreakingModel.ts';

/** 一次重试序列只计一次熔断结果，预算由调用方在外层结算。 */
export class ModelTransportStack {
  public static wrap(
    inner: ModelPort,
    retry: RetryPolicy | undefined,
    circuit: Pick<CircuitBreakerOptions, 'failureThreshold' | 'openMs'> | undefined,
  ): ModelPort {
    const model = retry === undefined ? inner : new RetryingModel(inner, {
      maxAttempts: retry.maxAttempts,
      baseDelayMs: retry.baseDelayMs,
      maxDelayMs: retry.maxDelayMs,
      jitter: retry.jitter,
    });
    if (circuit === undefined) return model;
    return new CircuitBreakingModel(model, new CircuitBreaker('model', {
      failureThreshold: circuit.failureThreshold,
      openMs: circuit.openMs,
    }));
  }
}
