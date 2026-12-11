/**
 * 0 覆盖清扫 · `src/kernel/context/**`（12 个文件）。
 * 
 * 语料索引 / 查询结果 / 解析产物 / 视图的只读形状声明；无运行时可调用面：import 即覆盖。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ZeroModuleProbe, type ZeroModuleSpec } from './zeroModuleProbe.ts';
import * as msrc_kernel_context_contextEngine_indexedCorpus_ts from '../../../../../src/kernel/context/contextEngine/indexedCorpus.ts';
import * as msrc_kernel_context_contextEngine_queryResult_ts from '../../../../../src/kernel/context/contextEngine/queryResult.ts';
import * as msrc_kernel_context_corpusFileParser_parsedCorpusFile_ts from '../../../../../src/kernel/context/corpusFileParser/parsedCorpusFile.ts';
import * as msrc_kernel_context_corpusIndexFactory_cacheEntry_ts from '../../../../../src/kernel/context/corpusIndexFactory/cacheEntry.ts';
import * as msrc_kernel_context_hybridRanker_hybridRankInput_ts from '../../../../../src/kernel/context/hybridRanker/hybridRankInput.ts';
import * as msrc_kernel_context_longHorizonProtocol_longHorizonVerifyResult_ts from '../../../../../src/kernel/context/longHorizonProtocol/longHorizonVerifyResult.ts';
import * as msrc_kernel_context_queryStages_candidateSearch_searchCorpusView_ts from '../../../../../src/kernel/context/queryStages/candidateSearch/searchCorpusView.ts';
import * as msrc_kernel_context_queryStages_symbolFileFusion_fusionCorpusView_ts from '../../../../../src/kernel/context/queryStages/symbolFileFusion/fusionCorpusView.ts';
import * as msrc_kernel_context_repoMap_repoMapContextEngine_resolvedRepoMapKnobs_ts from '../../../../../src/kernel/context/repoMap/repoMapContextEngine/resolvedRepoMapKnobs.ts';
import * as msrc_kernel_context_repoMap_repoMapPayload_corpusSymbolView_ts from '../../../../../src/kernel/context/repoMap/repoMapPayload/corpusSymbolView.ts';
import * as msrc_kernel_context_repoMap_repoMapPayload_repoMapPayloadInput_ts from '../../../../../src/kernel/context/repoMap/repoMapPayload/repoMapPayloadInput.ts';
import * as msrc_kernel_context_toolResultSpiller_spillerOptions_ts from '../../../../../src/kernel/context/toolResultSpiller/spillerOptions.ts';

const specs: readonly ZeroModuleSpec[] = [
  {
    modulePath: 'src/kernel/context/contextEngine/indexedCorpus.ts',
    namespace: msrc_kernel_context_contextEngine_indexedCorpus_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/context/contextEngine/queryResult.ts',
    namespace: msrc_kernel_context_contextEngine_queryResult_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/context/corpusFileParser/parsedCorpusFile.ts',
    namespace: msrc_kernel_context_corpusFileParser_parsedCorpusFile_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/context/corpusIndexFactory/cacheEntry.ts',
    namespace: msrc_kernel_context_corpusIndexFactory_cacheEntry_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/context/hybridRanker/hybridRankInput.ts',
    namespace: msrc_kernel_context_hybridRanker_hybridRankInput_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/context/longHorizonProtocol/longHorizonVerifyResult.ts',
    namespace: msrc_kernel_context_longHorizonProtocol_longHorizonVerifyResult_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/context/queryStages/candidateSearch/searchCorpusView.ts',
    namespace: msrc_kernel_context_queryStages_candidateSearch_searchCorpusView_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/context/queryStages/symbolFileFusion/fusionCorpusView.ts',
    namespace: msrc_kernel_context_queryStages_symbolFileFusion_fusionCorpusView_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/context/repoMap/repoMapContextEngine/resolvedRepoMapKnobs.ts',
    namespace: msrc_kernel_context_repoMap_repoMapContextEngine_resolvedRepoMapKnobs_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/context/repoMap/repoMapPayload/corpusSymbolView.ts',
    namespace: msrc_kernel_context_repoMap_repoMapPayload_corpusSymbolView_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/context/repoMap/repoMapPayload/repoMapPayloadInput.ts',
    namespace: msrc_kernel_context_repoMap_repoMapPayload_repoMapPayloadInput_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/context/toolResultSpiller/spillerOptions.ts',
    namespace: msrc_kernel_context_toolResultSpiller_spillerOptions_ts,
    runtimeExports: [],
  },
];

test('0 覆盖清扫 · context：12 个只读形状文件可加载且只有类型导出', () => {
  assert.equal(ZeroModuleProbe.assertAll(specs), true);
});
