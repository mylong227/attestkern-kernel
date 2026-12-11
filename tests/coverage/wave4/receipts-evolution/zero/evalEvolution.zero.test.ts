/**
 * 0 覆盖清扫 · `src/kernel/eval/**` + `src/kernel/evolution/**`（13 个文件）。
 * 
 * 长任务评测与演化装配的入参/报告/选项声明；无运行时可调用面：import 即覆盖。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ZeroModuleProbe, type ZeroModuleSpec } from './zeroModuleProbe.ts';
import * as msrc_kernel_eval_longTaskAgentRunner_longTaskAgentReport_ts from '../../../../../src/kernel/eval/longTaskAgentRunner/longTaskAgentReport.ts';
import * as msrc_kernel_eval_longTaskAgentRunner_longTaskAgentRunnerOptions_ts from '../../../../../src/kernel/eval/longTaskAgentRunner/longTaskAgentRunnerOptions.ts';
import * as msrc_kernel_eval_longTaskAgentRunner_longTaskAgentTaskReport_ts from '../../../../../src/kernel/eval/longTaskAgentRunner/longTaskAgentTaskReport.ts';
import * as msrc_kernel_eval_longTaskCatalog_longTaskRun_ts from '../../../../../src/kernel/eval/longTaskCatalog/longTaskRun.ts';
import * as msrc_kernel_eval_longTaskCatalog_longTaskTaskSummary_ts from '../../../../../src/kernel/eval/longTaskCatalog/longTaskTaskSummary.ts';
import * as msrc_kernel_eval_longTaskCatalog_longTaskVerifyResult_ts from '../../../../../src/kernel/eval/longTaskCatalog/longTaskVerifyResult.ts';
import * as msrc_kernel_eval_reliabilityReport_reliabilityInput_ts from '../../../../../src/kernel/eval/reliabilityReport/reliabilityInput.ts';
import * as msrc_kernel_evolution_bucketedCoverageMeter_bucketCoverageEntry_ts from '../../../../../src/kernel/evolution/bucketedCoverageMeter/bucketCoverageEntry.ts';
import * as msrc_kernel_evolution_evolutionKernel_evolutionKernelOptions_ts from '../../../../../src/kernel/evolution/evolutionKernel/evolutionKernelOptions.ts';
import * as msrc_kernel_evolution_promotionAdmission_promotionAdmissionOptions_ts from '../../../../../src/kernel/evolution/promotionAdmission/promotionAdmissionOptions.ts';
import * as msrc_kernel_evolution_rlvrController_rlvrEvolutionBundle_ts from '../../../../../src/kernel/evolution/rlvrController/rlvrEvolutionBundle.ts';
import * as msrc_kernel_evolution_rlvrController_rlvrEvolutionOptions_ts from '../../../../../src/kernel/evolution/rlvrController/rlvrEvolutionOptions.ts';
import * as msrc_kernel_evolution_signalIngestor_signalIngestorOptions_ts from '../../../../../src/kernel/evolution/signalIngestor/signalIngestorOptions.ts';

const specs: readonly ZeroModuleSpec[] = [
  {
    modulePath: 'src/kernel/eval/longTaskAgentRunner/longTaskAgentReport.ts',
    namespace: msrc_kernel_eval_longTaskAgentRunner_longTaskAgentReport_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/eval/longTaskAgentRunner/longTaskAgentRunnerOptions.ts',
    namespace: msrc_kernel_eval_longTaskAgentRunner_longTaskAgentRunnerOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/eval/longTaskAgentRunner/longTaskAgentTaskReport.ts',
    namespace: msrc_kernel_eval_longTaskAgentRunner_longTaskAgentTaskReport_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/eval/longTaskCatalog/longTaskRun.ts',
    namespace: msrc_kernel_eval_longTaskCatalog_longTaskRun_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/eval/longTaskCatalog/longTaskTaskSummary.ts',
    namespace: msrc_kernel_eval_longTaskCatalog_longTaskTaskSummary_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/eval/longTaskCatalog/longTaskVerifyResult.ts',
    namespace: msrc_kernel_eval_longTaskCatalog_longTaskVerifyResult_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/eval/reliabilityReport/reliabilityInput.ts',
    namespace: msrc_kernel_eval_reliabilityReport_reliabilityInput_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/evolution/bucketedCoverageMeter/bucketCoverageEntry.ts',
    namespace: msrc_kernel_evolution_bucketedCoverageMeter_bucketCoverageEntry_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/evolution/evolutionKernel/evolutionKernelOptions.ts',
    namespace: msrc_kernel_evolution_evolutionKernel_evolutionKernelOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/evolution/promotionAdmission/promotionAdmissionOptions.ts',
    namespace: msrc_kernel_evolution_promotionAdmission_promotionAdmissionOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/evolution/rlvrController/rlvrEvolutionBundle.ts',
    namespace: msrc_kernel_evolution_rlvrController_rlvrEvolutionBundle_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/evolution/rlvrController/rlvrEvolutionOptions.ts',
    namespace: msrc_kernel_evolution_rlvrController_rlvrEvolutionOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/evolution/signalIngestor/signalIngestorOptions.ts',
    namespace: msrc_kernel_evolution_signalIngestor_signalIngestorOptions_ts,
    runtimeExports: [],
  },
];

test('0 覆盖清扫 · eval/evolution：13 个选项/报告声明文件可加载且只有类型导出', () => {
  assert.equal(ZeroModuleProbe.assertAll(specs), true);
});
