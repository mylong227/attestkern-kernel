import { describe, expect, it } from 'vitest';

import * as mod0 from '../../../../src/kernel/security/autonomyCalibrator.ts';
import * as mod1 from '../../../../src/kernel/security/autonomyCalibrator/calibrationEffectClass.ts';
import * as mod2 from '../../../../src/kernel/security/autonomyCalibrator/calibrationSnapshot.ts';
import * as mod3 from '../../../../src/kernel/security/autonomyCalibrator/classBudget.ts';
import * as mod4 from '../../../../src/kernel/security/calibrationUnitsJournal.ts';
import * as mod5 from '../../../../src/kernel/security/calibrationUnitsJournal/journalState.ts';
import * as mod6 from '../../../../src/kernel/security/capabilityLedger.ts';
import * as mod7 from '../../../../src/kernel/security/capflowPolicy.ts';
import * as mod8 from '../../../../src/kernel/security/capflowPolicy/loadedRule.ts';
import * as mod9 from '../../../../src/kernel/security/conformalEvidenceBuilder.ts';
import * as mod10 from '../../../../src/kernel/security/conformalEvidenceBuilder/conformalSnapshotInput.ts';
import * as mod11 from '../../../../src/kernel/security/conformalRiskCalibrator.ts';
import * as mod12 from '../../../../src/kernel/security/conformalRiskCalibrator/calibrationResult.ts';
import * as mod13 from '../../../../src/kernel/security/contextTaint.ts';
import * as mod14 from '../../../../src/kernel/security/contextTaint/contextTaint.ts';
import * as mod15 from '../../../../src/kernel/security/contextTaint/contextTaintAccumulator.ts';
import * as mod16 from '../../../../src/kernel/security/ctaRequestContext.ts';
import * as mod17 from '../../../../src/kernel/security/delegationChain.ts';
import * as mod18 from '../../../../src/kernel/security/delegationChain/attenuateDelegationInput.ts';
import * as mod19 from '../../../../src/kernel/security/delegationChain/issueRootDelegationInput.ts';
import * as mod20 from '../../../../src/kernel/security/delegationTrustRegistry.ts';
import * as mod21 from '../../../../src/kernel/security/egressPolicy.ts';
import * as mod22 from '../../../../src/kernel/security/egressPolicy/egressPolicyOptions.ts';
import * as mod23 from '../../../../src/kernel/security/egressPolicy/egressVerdict.ts';
import * as mod24 from '../../../../src/kernel/security/enforcementModeResolver.ts';
import * as mod25 from '../../../../src/kernel/security/pinnedFetch.ts';
import * as mod26 from '../../../../src/kernel/security/promptInjectionGuard.ts';
import * as mod27 from '../../../../src/kernel/security/promptInjectionGuard/injectionHit.ts';
import * as mod28 from '../../../../src/kernel/security/promptInjectionGuard/injectionScan.ts';
import * as mod29 from '../../../../src/kernel/security/promptInjectionGuard/injectionSeverity.ts';
import * as mod30 from '../../../../src/kernel/security/provenanceTracker.ts';
import * as mod31 from '../../../../src/kernel/security/publicKeyDelegationVerifier.ts';
import * as mod32 from '../../../../src/kernel/security/rbacPolicy.ts';
import * as mod33 from '../../../../src/kernel/security/rbacPolicy/rbacPolicyOptions.ts';
import * as mod34 from '../../../../src/kernel/security/rbacPolicy/roleSpec.ts';
import * as mod35 from '../../../../src/kernel/security/sandboxDenial.ts';
import * as mod36 from '../../../../src/kernel/security/serverAuthGuard.ts';
import * as mod37 from '../../../../src/kernel/security/ssrfGuard.ts';
import * as mod38 from '../../../../src/kernel/security/ssrfGuard/ssrfDnsResolver.ts';
import * as mod39 from '../../../../src/kernel/security/ssrfGuard/ssrfVerdict.ts';
import * as mod40 from '../../../../src/kernel/security/ssrfPolicy.ts';
import * as mod41 from '../../../../src/kernel/security/taintAttestationBuilder.ts';
import * as mod42 from '../../../../src/kernel/security/taintAttestationBuilder/buildTaintAttestationInput.ts';
import * as mod43 from '../../../../src/kernel/security/toolIntentPolicy.ts';
import * as mod44 from '../../../../src/kernel/security/toolIntentPolicy/toolIntent.ts';
import * as mod45 from '../../../../src/kernel/security/toolIntentPolicy/toolIntentDecision.ts';
import * as mod46 from '../../../../src/kernel/security/toolIntentPolicy/toolIntentMode.ts';
import * as mod47 from '../../../../src/kernel/security/toolOutputTrust.ts';
import * as mod48 from '../../../../src/kernel/security/toolRiskScorer.ts';
import * as mod49 from '../../../../src/kernel/security/toolRiskScorer/riskScorerWeights.ts';

/**
 * 覆盖率探针：静态加载 `src/kernel/security` 全量模块，生成精确未覆盖行/分支地图。
 * 仅用于缺口定位；缺口补齐后该探针仍保留为「域内模块全部可加载」的守卫。
 */
const MODULES: readonly (readonly [string, object])[] = [
  ['security/autonomyCalibrator.ts', mod0],
  ['security/autonomyCalibrator/calibrationEffectClass.ts', mod1],
  ['security/autonomyCalibrator/calibrationSnapshot.ts', mod2],
  ['security/autonomyCalibrator/classBudget.ts', mod3],
  ['security/calibrationUnitsJournal.ts', mod4],
  ['security/calibrationUnitsJournal/journalState.ts', mod5],
  ['security/capabilityLedger.ts', mod6],
  ['security/capflowPolicy.ts', mod7],
  ['security/capflowPolicy/loadedRule.ts', mod8],
  ['security/conformalEvidenceBuilder.ts', mod9],
  ['security/conformalEvidenceBuilder/conformalSnapshotInput.ts', mod10],
  ['security/conformalRiskCalibrator.ts', mod11],
  ['security/conformalRiskCalibrator/calibrationResult.ts', mod12],
  ['security/contextTaint.ts', mod13],
  ['security/contextTaint/contextTaint.ts', mod14],
  ['security/contextTaint/contextTaintAccumulator.ts', mod15],
  ['security/ctaRequestContext.ts', mod16],
  ['security/delegationChain.ts', mod17],
  ['security/delegationChain/attenuateDelegationInput.ts', mod18],
  ['security/delegationChain/issueRootDelegationInput.ts', mod19],
  ['security/delegationTrustRegistry.ts', mod20],
  ['security/egressPolicy.ts', mod21],
  ['security/egressPolicy/egressPolicyOptions.ts', mod22],
  ['security/egressPolicy/egressVerdict.ts', mod23],
  ['security/enforcementModeResolver.ts', mod24],
  ['security/pinnedFetch.ts', mod25],
  ['security/promptInjectionGuard.ts', mod26],
  ['security/promptInjectionGuard/injectionHit.ts', mod27],
  ['security/promptInjectionGuard/injectionScan.ts', mod28],
  ['security/promptInjectionGuard/injectionSeverity.ts', mod29],
  ['security/provenanceTracker.ts', mod30],
  ['security/publicKeyDelegationVerifier.ts', mod31],
  ['security/rbacPolicy.ts', mod32],
  ['security/rbacPolicy/rbacPolicyOptions.ts', mod33],
  ['security/rbacPolicy/roleSpec.ts', mod34],
  ['security/sandboxDenial.ts', mod35],
  ['security/serverAuthGuard.ts', mod36],
  ['security/ssrfGuard.ts', mod37],
  ['security/ssrfGuard/ssrfDnsResolver.ts', mod38],
  ['security/ssrfGuard/ssrfVerdict.ts', mod39],
  ['security/ssrfPolicy.ts', mod40],
  ['security/taintAttestationBuilder.ts', mod41],
  ['security/taintAttestationBuilder/buildTaintAttestationInput.ts', mod42],
  ['security/toolIntentPolicy.ts', mod43],
  ['security/toolIntentPolicy/toolIntent.ts', mod44],
  ['security/toolIntentPolicy/toolIntentDecision.ts', mod45],
  ['security/toolIntentPolicy/toolIntentMode.ts', mod46],
  ['security/toolOutputTrust.ts', mod47],
  ['security/toolRiskScorer.ts', mod48],
  ['security/toolRiskScorer/riskScorerWeights.ts', mod49],
];

describe('attestkern-200c security import harness', () => {
  it('loads every module in the domain', () => {
    expect(MODULES.length).toBe(50);
    for (const [name, mod] of MODULES) {
      expect(typeof name).toBe('string');
      expect(mod).toBeTypeOf('object');
    }
  });
});
