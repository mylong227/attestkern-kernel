import { describe, expect, it } from 'vitest';

import * as mod0 from '../../../../src/kernel/plugin/bundleCodec.ts';
import * as mod1 from '../../../../src/kernel/plugin/bundleCodec/bundleReadResult.ts';
import * as mod2 from '../../../../src/kernel/plugin/bundledRegistry.ts';
import * as mod3 from '../../../../src/kernel/plugin/bundledRegistry/bundledPlugin.ts';
import * as mod4 from '../../../../src/kernel/plugin/bundledSource.ts';
import * as mod5 from '../../../../src/kernel/plugin/canonicalManifest.ts';
import * as mod6 from '../../../../src/kernel/plugin/fileRegistrySource.ts';
import * as mod7 from '../../../../src/kernel/plugin/localDirSource.ts';
import * as mod8 from '../../../../src/kernel/plugin/manifest.ts';
import * as mod9 from '../../../../src/kernel/plugin/manifest/pluginDescriptor.ts';
import * as mod10 from '../../../../src/kernel/plugin/packGrader.ts';
import * as mod11 from '../../../../src/kernel/plugin/packGrader/packGradeCode.ts';
import * as mod12 from '../../../../src/kernel/plugin/packGrader/packGradeInput.ts';
import * as mod13 from '../../../../src/kernel/plugin/packGrader/packGradeObserver.ts';
import * as mod14 from '../../../../src/kernel/plugin/packGrader/packGradeReport.ts';
import * as mod15 from '../../../../src/kernel/plugin/packGrader/packRating.ts';
import * as mod16 from '../../../../src/kernel/plugin/packGrader/sandboxLegVerdict.ts';
import * as mod17 from '../../../../src/kernel/plugin/packStaticScanner.ts';
import * as mod18 from '../../../../src/kernel/plugin/packStaticScanner/findingSeverity.ts';
import * as mod19 from '../../../../src/kernel/plugin/packStaticScanner/packCapability.ts';
import * as mod20 from '../../../../src/kernel/plugin/packStaticScanner/packFinding.ts';
import * as mod21 from '../../../../src/kernel/plugin/packStaticScanner/packScanReport.ts';
import * as mod22 from '../../../../src/kernel/plugin/packStaticScanner/scanRule.ts';
import * as mod23 from '../../../../src/kernel/plugin/permission.ts';
import * as mod24 from '../../../../src/kernel/plugin/permissionDeniedError.ts';
import * as mod25 from '../../../../src/kernel/plugin/permissionGate.ts';
import * as mod26 from '../../../../src/kernel/plugin/permissionGate/permissionDecision.ts';
import * as mod27 from '../../../../src/kernel/plugin/plugin.ts';
import * as mod28 from '../../../../src/kernel/plugin/pluginApplyContext.ts';
import * as mod29 from '../../../../src/kernel/plugin/pluginBundler.ts';
import * as mod30 from '../../../../src/kernel/plugin/pluginBundler/bundleManifest.ts';
import * as mod31 from '../../../../src/kernel/plugin/pluginBundler/bundlePatch.ts';
import * as mod32 from '../../../../src/kernel/plugin/pluginBundler/bundlePluginRef.ts';
import * as mod33 from '../../../../src/kernel/plugin/pluginBundler/packBundleOptions.ts';
import * as mod34 from '../../../../src/kernel/plugin/pluginBundler/packBundleResult.ts';
import * as mod35 from '../../../../src/kernel/plugin/pluginBundler/unpackBundleOptions.ts';
import * as mod36 from '../../../../src/kernel/plugin/pluginBundler/unpackBundleResult.ts';
import * as mod37 from '../../../../src/kernel/plugin/pluginLoader.ts';
import * as mod38 from '../../../../src/kernel/plugin/pluginManager.ts';
import * as mod39 from '../../../../src/kernel/plugin/pluginProfileStore.ts';
import * as mod40 from '../../../../src/kernel/plugin/pluginProfileStore/applyProfileOptions.ts';
import * as mod41 from '../../../../src/kernel/plugin/pluginProfileStore/pluginProfileSummary.ts';
import * as mod42 from '../../../../src/kernel/plugin/pluginRegistry.ts';
import * as mod43 from '../../../../src/kernel/plugin/pluginRegistry/pluginRegistryOptions.ts';
import * as mod44 from '../../../../src/kernel/plugin/pluginServiceContainer.ts';
import * as mod45 from '../../../../src/kernel/plugin/pluginServiceContainer/registrarToolPort.ts';
import * as mod46 from '../../../../src/kernel/plugin/pluginSignature.ts';
import * as mod47 from '../../../../src/kernel/plugin/pluginSignature/signedPluginManifest.ts';
import * as mod48 from '../../../../src/kernel/plugin/privateSkillSource.ts';
import * as mod49 from '../../../../src/kernel/plugin/privateSkillSource/bundleTrustTier.ts';
import * as mod50 from '../../../../src/kernel/plugin/privateSkillSource/privateSkillSourceOptions.ts';
import * as mod51 from '../../../../src/kernel/plugin/privateSkillSource/skillSourceDenialCode.ts';
import * as mod52 from '../../../../src/kernel/plugin/privateSkillSource/skillSourceEntry.ts';
import * as mod53 from '../../../../src/kernel/plugin/privateSkillSource/skillSourceObserver.ts';
import * as mod54 from '../../../../src/kernel/plugin/privateSkillSource/skillSourceSyncReport.ts';
import * as mod55 from '../../../../src/kernel/plugin/registrySources.ts';
import * as mod56 from '../../../../src/kernel/plugin/registrySourcesShared.ts';
import * as mod57 from '../../../../src/kernel/plugin/registrySourcesShared/registrySource.ts';
import * as mod58 from '../../../../src/kernel/plugin/registrySourcesShared/remoteDownloader.ts';
import * as mod59 from '../../../../src/kernel/plugin/registrySourcesShared/remoteFetcher.ts';
import * as mod60 from '../../../../src/kernel/plugin/remoteHttpSource.ts';
import * as mod61 from '../../../../src/kernel/plugin/sandbox.ts';
import * as mod62 from '../../../../src/kernel/plugin/worker/pluginWorkerLimits.ts';
import * as mod63 from '../../../../src/kernel/plugin/worker/pluginWorkerMetrics.ts';
import * as mod64 from '../../../../src/kernel/plugin/worker/pluginWorkerMetrics/pluginWorkerMetricsSnapshot.ts';
import * as mod65 from '../../../../src/kernel/plugin/worker/pluginWorkerSupervisor.ts';
import * as mod66 from '../../../../src/kernel/plugin/worker/pluginWorkerSupervisor/pluginWorkerState.ts';
import * as mod67 from '../../../../src/kernel/plugin/worker/pluginWorkerSupervisor/pluginWorkerSupervisorOptions.ts';
import * as mod68 from '../../../../src/kernel/plugin/worker/pluginWorkerSupervisor/pluginWorkerToolRegistrar.ts';
import * as mod69 from '../../../../src/kernel/plugin/worker/remotePlugin.ts';
import * as mod70 from '../../../../src/kernel/plugin/worker/remotePlugin/registrarToolPort.ts';
import * as mod71 from '../../../../src/kernel/plugin/worker/remotePlugin/remotePluginOptions.ts';
import * as mod72 from '../../../../src/kernel/plugin/worker/remotePlugin/remotePluginRestartPolicy.ts';
import * as mod73 from '../../../../src/kernel/plugin/worker/workerCapabilityBroker.ts';
import * as mod74 from '../../../../src/kernel/plugin/worker/workerCapabilityBroker/safeReadResult.ts';
import * as mod75 from '../../../../src/kernel/plugin/worker/workerCapabilityBroker/workerCapabilityCall.ts';
import * as mod76 from '../../../../src/kernel/plugin/worker/workerSpawnSpecBuilder.ts';
import * as mod77 from '../../../../src/kernel/plugin/worker/workerSpawnSpecBuilder/workerSpawnSpec.ts';
import * as mod78 from '../../../../src/kernel/plugin/worker/workerSpawnSpecBuilder/workerSpawnSpecOptions.ts';
import * as mod79 from '../../../../src/kernel/plugin/zip.ts';
import * as mod80 from '../../../../src/kernel/plugin/zip/zipEntry.ts';

/**
 * 覆盖率探针：静态加载 `src/kernel/plugin` 全量模块，生成精确未覆盖行/分支地图。
 * 仅用于缺口定位；缺口补齐后该探针仍保留为「域内模块全部可加载」的守卫。
 */
const MODULES: readonly (readonly [string, object])[] = [
  ['plugin/bundleCodec.ts', mod0],
  ['plugin/bundleCodec/bundleReadResult.ts', mod1],
  ['plugin/bundledRegistry.ts', mod2],
  ['plugin/bundledRegistry/bundledPlugin.ts', mod3],
  ['plugin/bundledSource.ts', mod4],
  ['plugin/canonicalManifest.ts', mod5],
  ['plugin/fileRegistrySource.ts', mod6],
  ['plugin/localDirSource.ts', mod7],
  ['plugin/manifest.ts', mod8],
  ['plugin/manifest/pluginDescriptor.ts', mod9],
  ['plugin/packGrader.ts', mod10],
  ['plugin/packGrader/packGradeCode.ts', mod11],
  ['plugin/packGrader/packGradeInput.ts', mod12],
  ['plugin/packGrader/packGradeObserver.ts', mod13],
  ['plugin/packGrader/packGradeReport.ts', mod14],
  ['plugin/packGrader/packRating.ts', mod15],
  ['plugin/packGrader/sandboxLegVerdict.ts', mod16],
  ['plugin/packStaticScanner.ts', mod17],
  ['plugin/packStaticScanner/findingSeverity.ts', mod18],
  ['plugin/packStaticScanner/packCapability.ts', mod19],
  ['plugin/packStaticScanner/packFinding.ts', mod20],
  ['plugin/packStaticScanner/packScanReport.ts', mod21],
  ['plugin/packStaticScanner/scanRule.ts', mod22],
  ['plugin/permission.ts', mod23],
  ['plugin/permissionDeniedError.ts', mod24],
  ['plugin/permissionGate.ts', mod25],
  ['plugin/permissionGate/permissionDecision.ts', mod26],
  ['plugin/plugin.ts', mod27],
  ['plugin/pluginApplyContext.ts', mod28],
  ['plugin/pluginBundler.ts', mod29],
  ['plugin/pluginBundler/bundleManifest.ts', mod30],
  ['plugin/pluginBundler/bundlePatch.ts', mod31],
  ['plugin/pluginBundler/bundlePluginRef.ts', mod32],
  ['plugin/pluginBundler/packBundleOptions.ts', mod33],
  ['plugin/pluginBundler/packBundleResult.ts', mod34],
  ['plugin/pluginBundler/unpackBundleOptions.ts', mod35],
  ['plugin/pluginBundler/unpackBundleResult.ts', mod36],
  ['plugin/pluginLoader.ts', mod37],
  ['plugin/pluginManager.ts', mod38],
  ['plugin/pluginProfileStore.ts', mod39],
  ['plugin/pluginProfileStore/applyProfileOptions.ts', mod40],
  ['plugin/pluginProfileStore/pluginProfileSummary.ts', mod41],
  ['plugin/pluginRegistry.ts', mod42],
  ['plugin/pluginRegistry/pluginRegistryOptions.ts', mod43],
  ['plugin/pluginServiceContainer.ts', mod44],
  ['plugin/pluginServiceContainer/registrarToolPort.ts', mod45],
  ['plugin/pluginSignature.ts', mod46],
  ['plugin/pluginSignature/signedPluginManifest.ts', mod47],
  ['plugin/privateSkillSource.ts', mod48],
  ['plugin/privateSkillSource/bundleTrustTier.ts', mod49],
  ['plugin/privateSkillSource/privateSkillSourceOptions.ts', mod50],
  ['plugin/privateSkillSource/skillSourceDenialCode.ts', mod51],
  ['plugin/privateSkillSource/skillSourceEntry.ts', mod52],
  ['plugin/privateSkillSource/skillSourceObserver.ts', mod53],
  ['plugin/privateSkillSource/skillSourceSyncReport.ts', mod54],
  ['plugin/registrySources.ts', mod55],
  ['plugin/registrySourcesShared.ts', mod56],
  ['plugin/registrySourcesShared/registrySource.ts', mod57],
  ['plugin/registrySourcesShared/remoteDownloader.ts', mod58],
  ['plugin/registrySourcesShared/remoteFetcher.ts', mod59],
  ['plugin/remoteHttpSource.ts', mod60],
  ['plugin/sandbox.ts', mod61],
  ['plugin/worker/pluginWorkerLimits.ts', mod62],
  ['plugin/worker/pluginWorkerMetrics.ts', mod63],
  ['plugin/worker/pluginWorkerMetrics/pluginWorkerMetricsSnapshot.ts', mod64],
  ['plugin/worker/pluginWorkerSupervisor.ts', mod65],
  ['plugin/worker/pluginWorkerSupervisor/pluginWorkerState.ts', mod66],
  ['plugin/worker/pluginWorkerSupervisor/pluginWorkerSupervisorOptions.ts', mod67],
  ['plugin/worker/pluginWorkerSupervisor/pluginWorkerToolRegistrar.ts', mod68],
  ['plugin/worker/remotePlugin.ts', mod69],
  ['plugin/worker/remotePlugin/registrarToolPort.ts', mod70],
  ['plugin/worker/remotePlugin/remotePluginOptions.ts', mod71],
  ['plugin/worker/remotePlugin/remotePluginRestartPolicy.ts', mod72],
  ['plugin/worker/workerCapabilityBroker.ts', mod73],
  ['plugin/worker/workerCapabilityBroker/safeReadResult.ts', mod74],
  ['plugin/worker/workerCapabilityBroker/workerCapabilityCall.ts', mod75],
  ['plugin/worker/workerSpawnSpecBuilder.ts', mod76],
  ['plugin/worker/workerSpawnSpecBuilder/workerSpawnSpec.ts', mod77],
  ['plugin/worker/workerSpawnSpecBuilder/workerSpawnSpecOptions.ts', mod78],
  ['plugin/zip.ts', mod79],
  ['plugin/zip/zipEntry.ts', mod80],
];

describe('attestkern-200c plugin import harness', () => {
  it('loads every module in the domain', () => {
    expect(MODULES.length).toBe(81);
    for (const [name, mod] of MODULES) {
      expect(typeof name).toBe('string');
      expect(mod).toBeTypeOf('object');
    }
  });
});
