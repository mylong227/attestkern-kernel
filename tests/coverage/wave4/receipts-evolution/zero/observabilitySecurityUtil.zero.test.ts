/**
 * 0 覆盖清扫 · `observability` / `security` / `util` / `maintenance`（7 个文件）。
 * 
 * 观测采样、安全扫描结果、进程选项与维护报告的声明形状；无运行时可调用面：import 即覆盖。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ZeroModuleProbe, type ZeroModuleSpec } from './zeroModuleProbe.ts';
import * as msrc_kernel_observability_cacheHitRateWatch_cacheHitRateBreach_ts from '../../../../../src/kernel/observability/cacheHitRateWatch/cacheHitRateBreach.ts';
import * as msrc_kernel_observability_cacheHitRateWatch_cacheHitRateSample_ts from '../../../../../src/kernel/observability/cacheHitRateWatch/cacheHitRateSample.ts';
import * as msrc_kernel_observability_traceCollectingEventPort_traceCollectingOptions_ts from '../../../../../src/kernel/observability/traceCollectingEventPort/traceCollectingOptions.ts';
import * as msrc_kernel_security_egressPolicy_egressPolicyOptions_ts from '../../../../../src/kernel/security/egressPolicy/egressPolicyOptions.ts';
import * as msrc_kernel_security_promptInjectionGuard_injectionScan_ts from '../../../../../src/kernel/security/promptInjectionGuard/injectionScan.ts';
import * as msrc_kernel_util_asyncChildProcess_runProcessOptions_ts from '../../../../../src/kernel/util/asyncChildProcess/runProcessOptions.ts';
import * as msrc_kernel_maintenance_maintenanceRunner_maintenanceReport_ts from '../../../../../src/kernel/maintenance/maintenanceRunner/maintenanceReport.ts';

const specs: readonly ZeroModuleSpec[] = [
  {
    modulePath: 'src/kernel/observability/cacheHitRateWatch/cacheHitRateBreach.ts',
    namespace: msrc_kernel_observability_cacheHitRateWatch_cacheHitRateBreach_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/observability/cacheHitRateWatch/cacheHitRateSample.ts',
    namespace: msrc_kernel_observability_cacheHitRateWatch_cacheHitRateSample_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/observability/traceCollectingEventPort/traceCollectingOptions.ts',
    namespace: msrc_kernel_observability_traceCollectingEventPort_traceCollectingOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/security/egressPolicy/egressPolicyOptions.ts',
    namespace: msrc_kernel_security_egressPolicy_egressPolicyOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/security/promptInjectionGuard/injectionScan.ts',
    namespace: msrc_kernel_security_promptInjectionGuard_injectionScan_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/util/asyncChildProcess/runProcessOptions.ts',
    namespace: msrc_kernel_util_asyncChildProcess_runProcessOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/maintenance/maintenanceRunner/maintenanceReport.ts',
    namespace: msrc_kernel_maintenance_maintenanceRunner_maintenanceReport_ts,
    runtimeExports: [],
  },
];

test('0 覆盖清扫 · observability/security/util/maintenance：7 个声明文件可加载且只有类型导出', () => {
  assert.equal(ZeroModuleProbe.assertAll(specs), true);
});
