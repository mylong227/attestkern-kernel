import { describe, expect, it } from 'vitest';

import * as mod0 from '../../../../src/kernel/util/aesGcmSealer.ts';
import * as mod1 from '../../../../src/kernel/util/arrayAt.ts';
import * as mod2 from '../../../../src/kernel/util/asyncChildProcess.ts';
import * as mod3 from '../../../../src/kernel/util/asyncChildProcess/runProcessOptions.ts';
import * as mod4 from '../../../../src/kernel/util/asyncChildProcess/spawnSyncLikeResult.ts';
import * as mod5 from '../../../../src/kernel/util/asyncChildProcess/spawnSyncLikeUtf8Result.ts';
import * as mod6 from '../../../../src/kernel/util/async/eventLoopYield.ts';
import * as mod7 from '../../../../src/kernel/util/bootstrapTexts.ts';
import * as mod8 from '../../../../src/kernel/util/budgetedKnapsack.ts';
import * as mod9 from '../../../../src/kernel/util/budgetedKnapsack/knapsackItem.ts';
import * as mod10 from '../../../../src/kernel/util/budgetedKnapsack/knapsackSelection.ts';
import * as mod11 from '../../../../src/kernel/util/builtinDefaults.ts';
import * as mod12 from '../../../../src/kernel/util/cancellationClassifier.ts';
import * as mod13 from '../../../../src/kernel/util/canonicalOrder.ts';
import * as mod14 from '../../../../src/kernel/util/commandCanonicalizer.ts';
import * as mod15 from '../../../../src/kernel/util/commandCanonicalizer/shellAtom.ts';
import * as mod16 from '../../../../src/kernel/util/commandCanonicalizer/shellAtomMode.ts';
import * as mod17 from '../../../../src/kernel/util/commandCanonicalizer/shellWord.ts';
import * as mod18 from '../../../../src/kernel/util/concurrency/asyncFileLock.ts';
import * as mod19 from '../../../../src/kernel/util/concurrency/asyncOperationQueue.ts';
import * as mod20 from '../../../../src/kernel/util/concurrency/atomicFileWriter.ts';
import * as mod21 from '../../../../src/kernel/util/concurrency/atomicFileWriter/atomicWriteOptions.ts';
import * as mod22 from '../../../../src/kernel/util/concurrency/circuitBreaker.ts';
import * as mod23 from '../../../../src/kernel/util/concurrency/circuitBreaker/circuitBreakerOptions.ts';
import * as mod24 from '../../../../src/kernel/util/concurrency/circuitBreaker/circuitSnapshot.ts';
import * as mod25 from '../../../../src/kernel/util/concurrency/circuitBreaker/circuitState.ts';
import * as mod26 from '../../../../src/kernel/util/concurrency/concurrencyLimiter.ts';
import * as mod27 from '../../../../src/kernel/util/concurrency/fairSessionScheduler.ts';
import * as mod28 from '../../../../src/kernel/util/concurrency/fairSessionScheduler/fairRunOptions.ts';
import * as mod29 from '../../../../src/kernel/util/concurrency/fairSessionScheduler/fairSchedulerStats.ts';
import * as mod30 from '../../../../src/kernel/util/concurrency/fairSessionScheduler/fairSessionSchedulerOptions.ts';
import * as mod31 from '../../../../src/kernel/util/concurrency/fairSessionScheduler/scheduledJob.ts';
import * as mod32 from '../../../../src/kernel/util/concurrency/fairSessionScheduler/sessionState.ts';
import * as mod33 from '../../../../src/kernel/util/concurrency/fileLock.ts';
import * as mod34 from '../../../../src/kernel/util/concurrency/fileLock/fileLockOptions.ts';
import * as mod35 from '../../../../src/kernel/util/concurrency/fileLock/fileLockOwner.ts';
import * as mod36 from '../../../../src/kernel/util/concurrency/keyedReadWriteLock.ts';
import * as mod37 from '../../../../src/kernel/util/concurrency/keyedReadWriteLock/lockEntry.ts';
import * as mod38 from '../../../../src/kernel/util/concurrency/keyedReadWriteLock/lockMode.ts';
import * as mod39 from '../../../../src/kernel/util/concurrency/keyedReadWriteLock/lockRelease.ts';
import * as mod40 from '../../../../src/kernel/util/concurrency/keyedReadWriteLock/lockWaitOptions.ts';
import * as mod41 from '../../../../src/kernel/util/concurrency/keyedReadWriteLock/readWriteLockStats.ts';
import * as mod42 from '../../../../src/kernel/util/concurrency/keyedReadWriteLock/waiter.ts';
import * as mod43 from '../../../../src/kernel/util/concurrency/lockCompromisedError.ts';
import * as mod44 from '../../../../src/kernel/util/concurrency/lockError.ts';
import * as mod45 from '../../../../src/kernel/util/concurrency/parallelMap.ts';
import * as mod46 from '../../../../src/kernel/util/concurrency/pendingRequests.ts';
import * as mod47 from '../../../../src/kernel/util/concurrency/pendingRequests/pendingEntry.ts';
import * as mod48 from '../../../../src/kernel/util/concurrency/retry.ts';
import * as mod49 from '../../../../src/kernel/util/concurrency/retry/backoffParams.ts';
import * as mod50 from '../../../../src/kernel/util/concurrency/retry/retryOptions.ts';
import * as mod51 from '../../../../src/kernel/util/concurrency/ucb1Bandit.ts';
import * as mod52 from '../../../../src/kernel/util/concurrency/ucb1Bandit/ucb1ArmStats.ts';
import * as mod53 from '../../../../src/kernel/util/concurrency/workerEntryUrl.ts';
import * as mod54 from '../../../../src/kernel/util/digestEquals.ts';
import * as mod55 from '../../../../src/kernel/util/dpapi.ts';
import * as mod56 from '../../../../src/kernel/util/durableJsonlAppender.ts';
import * as mod57 from '../../../../src/kernel/util/durableJsonlAppender/durableAppendOptions.ts';
import * as mod58 from '../../../../src/kernel/util/durableJsonlAppender/tornTailReport.ts';
import * as mod59 from '../../../../src/kernel/util/ed25519PublicKey.ts';
import * as mod60 from '../../../../src/kernel/util/eigenspectrum.ts';
import * as mod61 from '../../../../src/kernel/util/endpointDefaults.ts';
import * as mod62 from '../../../../src/kernel/util/endpointDefaults/modelAdapterDefaults.ts';
import * as mod63 from '../../../../src/kernel/util/endpointDefaults/serviceEndpointDefaults.ts';
import * as mod64 from '../../../../src/kernel/util/errorMessage.ts';
import * as mod65 from '../../../../src/kernel/util/fileErrorCode.ts';
import * as mod66 from '../../../../src/kernel/util/fileReadLimit.ts';
import * as mod67 from '../../../../src/kernel/util/globMatcher.ts';
import * as mod68 from '../../../../src/kernel/util/harnessTexts.ts';
import * as mod69 from '../../../../src/kernel/util/harnessTexts/checklistTextKey.ts';
import * as mod70 from '../../../../src/kernel/util/harnessTexts/compactionTextKey.ts';
import * as mod71 from '../../../../src/kernel/util/harnessTexts/completionTextKey.ts';
import * as mod72 from '../../../../src/kernel/util/harnessTexts/contextTextKey.ts';
import * as mod73 from '../../../../src/kernel/util/harnessTexts/evolutionTextKey.ts';
import * as mod74 from '../../../../src/kernel/util/harnessTexts/goalTextKey.ts';
import * as mod75 from '../../../../src/kernel/util/harnessTexts/guardianTextKey.ts';
import * as mod76 from '../../../../src/kernel/util/harnessTexts/harnessTexts.ts';
import * as mod77 from '../../../../src/kernel/util/harnessTexts/harnessTextsData.ts';
import * as mod78 from '../../../../src/kernel/util/harnessTexts/harnessTextsValues.ts';
import * as mod79 from '../../../../src/kernel/util/harnessTexts/inferShape.ts';
import * as mod80 from '../../../../src/kernel/util/harnessTexts/longHorizonTextKey.ts';
import * as mod81 from '../../../../src/kernel/util/harnessTexts/loopNudgeKey.ts';
import * as mod82 from '../../../../src/kernel/util/harnessTexts/memoryTextKey.ts';
import * as mod83 from '../../../../src/kernel/util/harnessTexts/planningTextKey.ts';
import * as mod84 from '../../../../src/kernel/util/harnessTexts/probeTextKey.ts';
import * as mod85 from '../../../../src/kernel/util/harnessTexts/reviewTextKey.ts';
import * as mod86 from '../../../../src/kernel/util/harnessTexts/runtimeTextKey.ts';
import * as mod87 from '../../../../src/kernel/util/harnessTexts/syntheticMessagesTextKey.ts';
import * as mod88 from '../../../../src/kernel/util/harnessTexts/workflowTextKey.ts';
import * as mod89 from '../../../../src/kernel/util/hashChain.ts';
import * as mod90 from '../../../../src/kernel/util/htmlToText.ts';
import * as mod91 from '../../../../src/kernel/util/id.ts';
import * as mod92 from '../../../../src/kernel/util/imageProbe.ts';
import * as mod93 from '../../../../src/kernel/util/imageProbe/imageInfo.ts';
import * as mod94 from '../../../../src/kernel/util/ipAddress.ts';
import * as mod95 from '../../../../src/kernel/util/jsonObjectFile.ts';
import * as mod96 from '../../../../src/kernel/util/jsonlBoundedLog.ts';
import * as mod97 from '../../../../src/kernel/util/jsonlLines.ts';
import * as mod98 from '../../../../src/kernel/util/lcsTable.ts';
import * as mod99 from '../../../../src/kernel/util/localDay.ts';
import * as mod100 from '../../../../src/kernel/util/logger.ts';
import * as mod101 from '../../../../src/kernel/util/logger/logLevel.ts';
import * as mod102 from '../../../../src/kernel/util/logger/logSink.ts';
import * as mod103 from '../../../../src/kernel/util/mimeType.ts';
import * as mod104 from '../../../../src/kernel/util/modelFinishReasons.ts';
import * as mod105 from '../../../../src/kernel/util/attestHome.ts';
import * as mod106 from '../../../../src/kernel/util/outputDecoder.ts';
import * as mod107 from '../../../../src/kernel/util/pathBoundary.ts';
import * as mod108 from '../../../../src/kernel/util/pathLock.ts';
import * as mod109 from '../../../../src/kernel/util/pathLock/pathLockHeldError.ts';
import * as mod110 from '../../../../src/kernel/util/pathLock/pathLockInfo.ts';
import * as mod111 from '../../../../src/kernel/util/pathTraversalError.ts';
import * as mod112 from '../../../../src/kernel/util/pdfTextExtractor.ts';
import * as mod113 from '../../../../src/kernel/util/portablePath.ts';
import * as mod114 from '../../../../src/kernel/util/posixShell.ts';
import * as mod115 from '../../../../src/kernel/util/quantileSketch.ts';
import * as mod116 from '../../../../src/kernel/util/quantileSketch/quantileTuple.ts';
import * as mod117 from '../../../../src/kernel/util/reDoSScreen.ts';
import * as mod118 from '../../../../src/kernel/util/reasoningBudget.ts';
import * as mod119 from '../../../../src/kernel/util/reportTexts.ts';
import * as mod120 from '../../../../src/kernel/util/reportTexts/inferShape.ts';
import * as mod121 from '../../../../src/kernel/util/reportTexts/modelProbeTextKey.ts';
import * as mod122 from '../../../../src/kernel/util/reportTexts/reportTexts.ts';
import * as mod123 from '../../../../src/kernel/util/reportTexts/reportTextsData.ts';
import * as mod124 from '../../../../src/kernel/util/reportTexts/reportTextsValues.ts';
import * as mod125 from '../../../../src/kernel/util/reportTexts/sandboxCapabilityTextKey.ts';
import * as mod126 from '../../../../src/kernel/util/reportTexts/workspaceTrustTextKey.ts';
import * as mod127 from '../../../../src/kernel/util/retrievalLimits.ts';
import * as mod128 from '../../../../src/kernel/util/runtimeLimits.ts';
import * as mod129 from '../../../../src/kernel/util/runtimeLimitsSchema.ts';
import * as mod130 from '../../../../src/kernel/util/runtimeLimitsSchema/limitBound.ts';
import * as mod131 from '../../../../src/kernel/util/runtimeLimitsSchema/limitSection.ts';
import * as mod132 from '../../../../src/kernel/util/runtimeLimits/limitEntry.ts';
import * as mod133 from '../../../../src/kernel/util/safePort.ts';
import * as mod134 from '../../../../src/kernel/util/secretRedactor.ts';
import * as mod135 from '../../../../src/kernel/util/sessionArchiveLayout.ts';
import * as mod136 from '../../../../src/kernel/util/sessionArchiveLayout/archiveMoveResult.ts';
import * as mod137 from '../../../../src/kernel/util/sessionEventValidator.ts';
import * as mod138 from '../../../../src/kernel/util/sessionFileCodec.ts';
import * as mod139 from '../../../../src/kernel/util/sessionSummaryBuilder.ts';
import * as mod140 from '../../../../src/kernel/util/sessionSummaryBuilder/sessionSummary.ts';
import * as mod141 from '../../../../src/kernel/util/sessionSummaryBuilder/summaryEvent.ts';
import * as mod142 from '../../../../src/kernel/util/sessionSummarySidecar.ts';
import * as mod143 from '../../../../src/kernel/util/sessionSummarySidecar/storedSessionSummary.ts';
import * as mod144 from '../../../../src/kernel/util/sessionSummarySidecar/summaryPayload.ts';
import * as mod145 from '../../../../src/kernel/util/shapeGuard.ts';
import * as mod146 from '../../../../src/kernel/util/shapeGuard/infer.ts';
import * as mod147 from '../../../../src/kernel/util/shapeGuard/shape.ts';
import * as mod148 from '../../../../src/kernel/util/shapeGuard/shapeCheck.ts';
import * as mod149 from '../../../../src/kernel/util/textBom.ts';
import * as mod150 from '../../../../src/kernel/util/textCatalog.ts';
import * as mod151 from '../../../../src/kernel/util/textCharacterMerge.ts';
import * as mod152 from '../../../../src/kernel/util/textCharacterMerge/charHunk.ts';
import * as mod153 from '../../../../src/kernel/util/textCharacterMerge/characterMergeResult.ts';
import * as mod154 from '../../../../src/kernel/util/textDiffSummary.ts';
import * as mod155 from '../../../../src/kernel/util/textMergeConflictMessage.ts';
import * as mod156 from '../../../../src/kernel/util/textThreeWayMerge.ts';
import * as mod157 from '../../../../src/kernel/util/textThreeWayMerge/lineHunk.ts';
import * as mod158 from '../../../../src/kernel/util/textThreeWayMerge/taggedHunk.ts';
import * as mod159 from '../../../../src/kernel/util/textThreeWayMerge/textMergeConflict.ts';
import * as mod160 from '../../../../src/kernel/util/textThreeWayMerge/textMergeResult.ts';
import * as mod161 from '../../../../src/kernel/util/tokenCount.ts';
import * as mod162 from '../../../../src/kernel/util/toolResultTexts.ts';
import * as mod163 from '../../../../src/kernel/util/toolRoundSanitizer.ts';
import * as mod164 from '../../../../src/kernel/util/toolTexts.ts';
import * as mod165 from '../../../../src/kernel/util/toolWorkspaceRoot.ts';
import * as mod166 from '../../../../src/kernel/util/unifiedDiff.ts';
import * as mod167 from '../../../../src/kernel/util/unifiedDiff/diffHunk.ts';
import * as mod168 from '../../../../src/kernel/util/unifiedDiff/diffOp.ts';
import * as mod169 from '../../../../src/kernel/util/verifyCommandRunner.ts';
import * as mod170 from '../../../../src/kernel/util/verifyCommandRunner/outputState.ts';
import * as mod171 from '../../../../src/kernel/util/verifyCommandRunner/verifyCommandOutcome.ts';
import * as mod172 from '../../../../src/kernel/util/workspaceFileWalker.ts';
import * as mod173 from '../../../../src/kernel/util/workspaceFileWalker/workspaceWalkOptions.ts';
import * as mod174 from '../../../../src/kernel/util/workspaceFileWalker/workspaceWalkResult.ts';
import * as mod175 from '../../../../src/kernel/util/workspaceGuard.ts';
import * as mod176 from '../../../../src/kernel/util/workspaceIdentity.ts';

/**
 * 覆盖率探针：静态加载 `src/kernel/util` 全量模块，生成精确未覆盖行/分支地图。
 * 仅用于缺口定位；缺口补齐后该探针仍保留为「域内模块全部可加载」的守卫。
 */
const MODULES: readonly (readonly [string, object])[] = [
  ['util/aesGcmSealer.ts', mod0],
  ['util/arrayAt.ts', mod1],
  ['util/asyncChildProcess.ts', mod2],
  ['util/asyncChildProcess/runProcessOptions.ts', mod3],
  ['util/asyncChildProcess/spawnSyncLikeResult.ts', mod4],
  ['util/asyncChildProcess/spawnSyncLikeUtf8Result.ts', mod5],
  ['util/async/eventLoopYield.ts', mod6],
  ['util/bootstrapTexts.ts', mod7],
  ['util/budgetedKnapsack.ts', mod8],
  ['util/budgetedKnapsack/knapsackItem.ts', mod9],
  ['util/budgetedKnapsack/knapsackSelection.ts', mod10],
  ['util/builtinDefaults.ts', mod11],
  ['util/cancellationClassifier.ts', mod12],
  ['util/canonicalOrder.ts', mod13],
  ['util/commandCanonicalizer.ts', mod14],
  ['util/commandCanonicalizer/shellAtom.ts', mod15],
  ['util/commandCanonicalizer/shellAtomMode.ts', mod16],
  ['util/commandCanonicalizer/shellWord.ts', mod17],
  ['util/concurrency/asyncFileLock.ts', mod18],
  ['util/concurrency/asyncOperationQueue.ts', mod19],
  ['util/concurrency/atomicFileWriter.ts', mod20],
  ['util/concurrency/atomicFileWriter/atomicWriteOptions.ts', mod21],
  ['util/concurrency/circuitBreaker.ts', mod22],
  ['util/concurrency/circuitBreaker/circuitBreakerOptions.ts', mod23],
  ['util/concurrency/circuitBreaker/circuitSnapshot.ts', mod24],
  ['util/concurrency/circuitBreaker/circuitState.ts', mod25],
  ['util/concurrency/concurrencyLimiter.ts', mod26],
  ['util/concurrency/fairSessionScheduler.ts', mod27],
  ['util/concurrency/fairSessionScheduler/fairRunOptions.ts', mod28],
  ['util/concurrency/fairSessionScheduler/fairSchedulerStats.ts', mod29],
  ['util/concurrency/fairSessionScheduler/fairSessionSchedulerOptions.ts', mod30],
  ['util/concurrency/fairSessionScheduler/scheduledJob.ts', mod31],
  ['util/concurrency/fairSessionScheduler/sessionState.ts', mod32],
  ['util/concurrency/fileLock.ts', mod33],
  ['util/concurrency/fileLock/fileLockOptions.ts', mod34],
  ['util/concurrency/fileLock/fileLockOwner.ts', mod35],
  ['util/concurrency/keyedReadWriteLock.ts', mod36],
  ['util/concurrency/keyedReadWriteLock/lockEntry.ts', mod37],
  ['util/concurrency/keyedReadWriteLock/lockMode.ts', mod38],
  ['util/concurrency/keyedReadWriteLock/lockRelease.ts', mod39],
  ['util/concurrency/keyedReadWriteLock/lockWaitOptions.ts', mod40],
  ['util/concurrency/keyedReadWriteLock/readWriteLockStats.ts', mod41],
  ['util/concurrency/keyedReadWriteLock/waiter.ts', mod42],
  ['util/concurrency/lockCompromisedError.ts', mod43],
  ['util/concurrency/lockError.ts', mod44],
  ['util/concurrency/parallelMap.ts', mod45],
  ['util/concurrency/pendingRequests.ts', mod46],
  ['util/concurrency/pendingRequests/pendingEntry.ts', mod47],
  ['util/concurrency/retry.ts', mod48],
  ['util/concurrency/retry/backoffParams.ts', mod49],
  ['util/concurrency/retry/retryOptions.ts', mod50],
  ['util/concurrency/ucb1Bandit.ts', mod51],
  ['util/concurrency/ucb1Bandit/ucb1ArmStats.ts', mod52],
  ['util/concurrency/workerEntryUrl.ts', mod53],
  ['util/digestEquals.ts', mod54],
  ['util/dpapi.ts', mod55],
  ['util/durableJsonlAppender.ts', mod56],
  ['util/durableJsonlAppender/durableAppendOptions.ts', mod57],
  ['util/durableJsonlAppender/tornTailReport.ts', mod58],
  ['util/ed25519PublicKey.ts', mod59],
  ['util/eigenspectrum.ts', mod60],
  ['util/endpointDefaults.ts', mod61],
  ['util/endpointDefaults/modelAdapterDefaults.ts', mod62],
  ['util/endpointDefaults/serviceEndpointDefaults.ts', mod63],
  ['util/errorMessage.ts', mod64],
  ['util/fileErrorCode.ts', mod65],
  ['util/fileReadLimit.ts', mod66],
  ['util/globMatcher.ts', mod67],
  ['util/harnessTexts.ts', mod68],
  ['util/harnessTexts/checklistTextKey.ts', mod69],
  ['util/harnessTexts/compactionTextKey.ts', mod70],
  ['util/harnessTexts/completionTextKey.ts', mod71],
  ['util/harnessTexts/contextTextKey.ts', mod72],
  ['util/harnessTexts/evolutionTextKey.ts', mod73],
  ['util/harnessTexts/goalTextKey.ts', mod74],
  ['util/harnessTexts/guardianTextKey.ts', mod75],
  ['util/harnessTexts/harnessTexts.ts', mod76],
  ['util/harnessTexts/harnessTextsData.ts', mod77],
  ['util/harnessTexts/harnessTextsValues.ts', mod78],
  ['util/harnessTexts/inferShape.ts', mod79],
  ['util/harnessTexts/longHorizonTextKey.ts', mod80],
  ['util/harnessTexts/loopNudgeKey.ts', mod81],
  ['util/harnessTexts/memoryTextKey.ts', mod82],
  ['util/harnessTexts/planningTextKey.ts', mod83],
  ['util/harnessTexts/probeTextKey.ts', mod84],
  ['util/harnessTexts/reviewTextKey.ts', mod85],
  ['util/harnessTexts/runtimeTextKey.ts', mod86],
  ['util/harnessTexts/syntheticMessagesTextKey.ts', mod87],
  ['util/harnessTexts/workflowTextKey.ts', mod88],
  ['util/hashChain.ts', mod89],
  ['util/htmlToText.ts', mod90],
  ['util/id.ts', mod91],
  ['util/imageProbe.ts', mod92],
  ['util/imageProbe/imageInfo.ts', mod93],
  ['util/ipAddress.ts', mod94],
  ['util/jsonObjectFile.ts', mod95],
  ['util/jsonlBoundedLog.ts', mod96],
  ['util/jsonlLines.ts', mod97],
  ['util/lcsTable.ts', mod98],
  ['util/localDay.ts', mod99],
  ['util/logger.ts', mod100],
  ['util/logger/logLevel.ts', mod101],
  ['util/logger/logSink.ts', mod102],
  ['util/mimeType.ts', mod103],
  ['util/modelFinishReasons.ts', mod104],
  ['util/attestHome.ts', mod105],
  ['util/outputDecoder.ts', mod106],
  ['util/pathBoundary.ts', mod107],
  ['util/pathLock.ts', mod108],
  ['util/pathLock/pathLockHeldError.ts', mod109],
  ['util/pathLock/pathLockInfo.ts', mod110],
  ['util/pathTraversalError.ts', mod111],
  ['util/pdfTextExtractor.ts', mod112],
  ['util/portablePath.ts', mod113],
  ['util/posixShell.ts', mod114],
  ['util/quantileSketch.ts', mod115],
  ['util/quantileSketch/quantileTuple.ts', mod116],
  ['util/reDoSScreen.ts', mod117],
  ['util/reasoningBudget.ts', mod118],
  ['util/reportTexts.ts', mod119],
  ['util/reportTexts/inferShape.ts', mod120],
  ['util/reportTexts/modelProbeTextKey.ts', mod121],
  ['util/reportTexts/reportTexts.ts', mod122],
  ['util/reportTexts/reportTextsData.ts', mod123],
  ['util/reportTexts/reportTextsValues.ts', mod124],
  ['util/reportTexts/sandboxCapabilityTextKey.ts', mod125],
  ['util/reportTexts/workspaceTrustTextKey.ts', mod126],
  ['util/retrievalLimits.ts', mod127],
  ['util/runtimeLimits.ts', mod128],
  ['util/runtimeLimitsSchema.ts', mod129],
  ['util/runtimeLimitsSchema/limitBound.ts', mod130],
  ['util/runtimeLimitsSchema/limitSection.ts', mod131],
  ['util/runtimeLimits/limitEntry.ts', mod132],
  ['util/safePort.ts', mod133],
  ['util/secretRedactor.ts', mod134],
  ['util/sessionArchiveLayout.ts', mod135],
  ['util/sessionArchiveLayout/archiveMoveResult.ts', mod136],
  ['util/sessionEventValidator.ts', mod137],
  ['util/sessionFileCodec.ts', mod138],
  ['util/sessionSummaryBuilder.ts', mod139],
  ['util/sessionSummaryBuilder/sessionSummary.ts', mod140],
  ['util/sessionSummaryBuilder/summaryEvent.ts', mod141],
  ['util/sessionSummarySidecar.ts', mod142],
  ['util/sessionSummarySidecar/storedSessionSummary.ts', mod143],
  ['util/sessionSummarySidecar/summaryPayload.ts', mod144],
  ['util/shapeGuard.ts', mod145],
  ['util/shapeGuard/infer.ts', mod146],
  ['util/shapeGuard/shape.ts', mod147],
  ['util/shapeGuard/shapeCheck.ts', mod148],
  ['util/textBom.ts', mod149],
  ['util/textCatalog.ts', mod150],
  ['util/textCharacterMerge.ts', mod151],
  ['util/textCharacterMerge/charHunk.ts', mod152],
  ['util/textCharacterMerge/characterMergeResult.ts', mod153],
  ['util/textDiffSummary.ts', mod154],
  ['util/textMergeConflictMessage.ts', mod155],
  ['util/textThreeWayMerge.ts', mod156],
  ['util/textThreeWayMerge/lineHunk.ts', mod157],
  ['util/textThreeWayMerge/taggedHunk.ts', mod158],
  ['util/textThreeWayMerge/textMergeConflict.ts', mod159],
  ['util/textThreeWayMerge/textMergeResult.ts', mod160],
  ['util/tokenCount.ts', mod161],
  ['util/toolResultTexts.ts', mod162],
  ['util/toolRoundSanitizer.ts', mod163],
  ['util/toolTexts.ts', mod164],
  ['util/toolWorkspaceRoot.ts', mod165],
  ['util/unifiedDiff.ts', mod166],
  ['util/unifiedDiff/diffHunk.ts', mod167],
  ['util/unifiedDiff/diffOp.ts', mod168],
  ['util/verifyCommandRunner.ts', mod169],
  ['util/verifyCommandRunner/outputState.ts', mod170],
  ['util/verifyCommandRunner/verifyCommandOutcome.ts', mod171],
  ['util/workspaceFileWalker.ts', mod172],
  ['util/workspaceFileWalker/workspaceWalkOptions.ts', mod173],
  ['util/workspaceFileWalker/workspaceWalkResult.ts', mod174],
  ['util/workspaceGuard.ts', mod175],
  ['util/workspaceIdentity.ts', mod176],
];

describe('attestkern-200c util import harness', () => {
  it('loads every module in the domain', () => {
    expect(MODULES.length).toBe(177);
    for (const [name, mod] of MODULES) {
      expect(typeof name).toBe('string');
      expect(mod).toBeTypeOf('object');
    }
  });
});
