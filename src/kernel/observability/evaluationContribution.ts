import type { ModuleBinding } from '../../contracts/ports/composition/moduleBinding.ts';
import type { RuntimeModulePorts } from '../../contracts/ports/composition/runtimeModulePorts.ts';
import { ContextCacheReadoutLedger } from './contextCacheReadoutLedger.ts';
import { ToolResultBudgetLedger } from './toolResultBudgetLedger.ts';

/** 计量只在主实例安装，两套读数同生效，子代不重复计算。 */
export class EvaluationContribution {
  public static readonly id = 'evaluation-ops';

  public static bind(): ModuleBinding<keyof ReturnType<typeof EvaluationContribution.checks>> {
    return {
      requiredPorts: [], optionalPorts: [],
      installer: () => ({
        contextCacheReadout: new ContextCacheReadoutLedger(),
        toolResultBudgetReadout: new ToolResultBudgetLedger(),
      }),
    };
  }

  public static checks(ports: Pick<RuntimeModulePorts, 'contextCacheReadout' | 'toolResultBudgetReadout'>, installed: boolean) {
    const valid = (store: typeof ports.contextCacheReadout | typeof ports.toolResultBudgetReadout): boolean =>
      installed ? typeof store?.record === 'function' && typeof store.latest === 'function' &&
        typeof store.totals === 'function' : store === undefined;
    return {
      contextCacheReadout: valid(ports.contextCacheReadout),
      toolResultBudgetReadout: valid(ports.toolResultBudgetReadout),
    };
  }
}
