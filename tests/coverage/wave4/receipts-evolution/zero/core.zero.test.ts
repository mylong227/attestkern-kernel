/**
 * 0 覆盖清扫 · `src/kernel/core/**`（12 个文件）。
 * 
 * 回合/会话/循环各层的入参与依赖形状声明；无运行时可调用面：import 即覆盖。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ZeroModuleProbe, type ZeroModuleSpec } from './zeroModuleProbe.ts';
import * as msrc_kernel_core_agent_sessionTurnInput_ts from '../../../../../src/kernel/core/agent/sessionTurnInput.ts';
import * as msrc_kernel_core_agentSessionRuntime_agentSessionOpen_ts from '../../../../../src/kernel/core/agentSessionRuntime/agentSessionOpen.ts';
import * as msrc_kernel_core_agentSessionRuntime_sessionReservation_ts from '../../../../../src/kernel/core/agentSessionRuntime/sessionReservation.ts';
import * as msrc_kernel_core_agentStepAssembler_agentStepAssemblerDeps_ts from '../../../../../src/kernel/core/agentStepAssembler/agentStepAssemblerDeps.ts';
import * as msrc_kernel_core_agentTurnFinalizer_agentTurnFinalizerOptions_ts from '../../../../../src/kernel/core/agentTurnFinalizer/agentTurnFinalizerOptions.ts';
import * as msrc_kernel_core_longHorizonCoordinator_longHorizonTurnRecord_ts from '../../../../../src/kernel/autonomy/longHorizonCoordinator/longHorizonTurnRecord.ts';
import * as msrc_kernel_core_loop_cancellationToken_abortListener_ts from '../../../../../src/kernel/core/loop/cancellationToken/abortListener.ts';
import * as msrc_kernel_core_loop_stepCalibratedApproval_calibratedApprovalOptions_ts from '../../../../../src/kernel/core/loop/stepCalibratedApproval/calibratedApprovalOptions.ts';
import * as msrc_kernel_core_loop_stepCtaEnforcer_stepCtaEnforcerOptions_ts from '../../../../../src/kernel/core/loop/stepCtaEnforcer/stepCtaEnforcerOptions.ts';
import * as msrc_kernel_core_loop_toolResultPipeline_toolResultPipelineOptions_ts from '../../../../../src/kernel/core/loop/toolResultPipeline/toolResultPipelineOptions.ts';
import * as msrc_kernel_core_loop_turnCompletionJudge_turnCompletionJudgeOptions_ts from '../../../../../src/kernel/core/loop/turnCompletionJudge/turnCompletionJudgeOptions.ts';
import * as msrc_kernel_core_turn_turnPolicy_turnPolicyInput_ts from '../../../../../src/kernel/core/turn/turnPolicy/turnPolicyInput.ts';

const specs: readonly ZeroModuleSpec[] = [
  {
    modulePath: 'src/kernel/core/agent/sessionTurnInput.ts',
    namespace: msrc_kernel_core_agent_sessionTurnInput_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/core/agentSessionRuntime/agentSessionOpen.ts',
    namespace: msrc_kernel_core_agentSessionRuntime_agentSessionOpen_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/core/agentSessionRuntime/sessionReservation.ts',
    namespace: msrc_kernel_core_agentSessionRuntime_sessionReservation_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/core/agentStepAssembler/agentStepAssemblerDeps.ts',
    namespace: msrc_kernel_core_agentStepAssembler_agentStepAssemblerDeps_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/core/agentTurnFinalizer/agentTurnFinalizerOptions.ts',
    namespace: msrc_kernel_core_agentTurnFinalizer_agentTurnFinalizerOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/core/longHorizonCoordinator/longHorizonTurnRecord.ts',
    namespace: msrc_kernel_core_longHorizonCoordinator_longHorizonTurnRecord_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/core/loop/cancellationToken/abortListener.ts',
    namespace: msrc_kernel_core_loop_cancellationToken_abortListener_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/core/loop/stepCalibratedApproval/calibratedApprovalOptions.ts',
    namespace: msrc_kernel_core_loop_stepCalibratedApproval_calibratedApprovalOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/core/loop/stepCtaEnforcer/stepCtaEnforcerOptions.ts',
    namespace: msrc_kernel_core_loop_stepCtaEnforcer_stepCtaEnforcerOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/core/loop/toolResultPipeline/toolResultPipelineOptions.ts',
    namespace: msrc_kernel_core_loop_toolResultPipeline_toolResultPipelineOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/core/loop/turnCompletionJudge/turnCompletionJudgeOptions.ts',
    namespace: msrc_kernel_core_loop_turnCompletionJudge_turnCompletionJudgeOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/core/turn/turnPolicy/turnPolicyInput.ts',
    namespace: msrc_kernel_core_turn_turnPolicy_turnPolicyInput_ts,
    runtimeExports: [],
  },
];

test('0 覆盖清扫 · core：12 个入参/依赖形状文件可加载且只有类型导出', () => {
  assert.equal(ZeroModuleProbe.assertAll(specs), true);
});
