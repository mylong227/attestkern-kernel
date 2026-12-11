/**
 * wave6 清扫 · 杂项纯逻辑（记忆间隔 / A/B 统计 / 预算计量 / BM25 / 工具缓存装饰器 /
 * 注入度量聚合 / shell 命令策略 / 原生 CLI 定位 / wasm 技能 Schema）。
 *
 * 覆盖既有判据未走到的出口；全部注入桩与受控输入，不触网、不起子进程。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { SpacingEffect } from '../../../../src/kernel/adapters/memory/spacingEffect.ts';
import { AbMetrics } from '../../../../src/kernel/eval/abMetrics.ts';
import { ToolResultBudgetMeter } from '../../../../src/kernel/observability/toolResultBudgetMeter.ts';
import { Bm25MemoryIndex } from '../../../../src/kernel/adapters/retrieval/bm25MemoryIndex.ts';
import { CachedToolPort } from '../../../../src/kernel/adapters/tool/cachedToolPort.ts';
import { InjectionSnapshotAggregator } from '../../../../src/kernel/eval/injectionSnapshotAggregator.ts';
import { ShellCommandPolicy } from '../../../../src/kernel/adapters/tool/shell/shellCommandPolicy.ts';
import { AttestCliLocator } from '../../../../src/kernel/native/attestCliLocator.ts';
import {
  MAX_WASM_SKILL_MODULE_BYTES,
  WasmSkillSchema,
} from '../../../../src/kernel/capability/schemas/wasmSkillSchema.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import type { MemoryFact } from '../../../../src/contracts/ports/memory/longTermMemory/memoryFact.ts';
import type { RetrievalDoc } from '../../../../src/contracts/ports/retrieval/retrievalDoc.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolResult } from '../../../../src/contracts/ports/tool/tool/toolResult.ts';

const roots: string[] = [];

/** 新建独立临时根。 */
const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-w-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

/** 记忆事实。 */
const factOf = (extra: Partial<MemoryFact> = {}): MemoryFact => ({
  id: 'f1',
  text: '事实',
  importance: 3,
  createdAt: '2026-01-01T00:00:00.000Z',
  sessionId: 'sess-1',
  source: 'tool',
  ...extra,
});

/** 检索文档。 */
const docOf = (id: string, sessionId: string, text: string): RetrievalDoc => ({
  id,
  sessionId,
  seq: Number(id.replace(/\D/gu, '')) || 1,
  role: 'user',
  text,
  ts: '2026-01-01T00:00:00.000Z',
});

/** 工具端口桩。 */
class ToolPortStub {
  public readonly name = 'inner-port';

  public list(): readonly ToolDefinition[] {
    return [];
  }

  public listDirect?(): readonly ToolDefinition[] {
    return [{ name: 'direct', description: 'd', parameters: { type: 'object', properties: {} } }];
  }

  public async execute(_call: ToolCall, _context: ToolContext): Promise<ToolResult> {
    return { callId: 'c1', ok: true };
  }

  public unregister?(name: string): boolean {
    return name === 'known';
  }

  public lastFailure?(sessionId: string): string | undefined {
    return sessionId === 's1' ? 'boom' : undefined;
  }
}

/** 按需裁剪可选方法：模拟旧第三方端口。 */
const portOf = (withOptional: boolean): ToolPort => {
  const stub = new ToolPortStub();
  if (withOptional) return stub as unknown as ToolPort;
  return {
    name: stub.name,
    list: () => stub.list(),
    execute: (call, context) => stub.execute(call, context),
  };
};

test('SpacingEffect：显式稳定度优先，非法值回落初值；强化判定与间隔重排', () => {
  assert.equal(SpacingEffect.stabilityOf(factOf({ stabilityDays: 12.5 })), 12.5);
  assert.equal(SpacingEffect.stabilityOf(factOf({ stabilityDays: 0 })), 90);
  assert.equal(SpacingEffect.stabilityOf(factOf({ stabilityDays: Number.NaN })), 90);

  assert.equal(SpacingEffect.shouldReinforce(factOf(), Date.now()), true);
  assert.equal(
    SpacingEffect.shouldReinforce(factOf({ lastRecallAt: 'not-a-date' }), Date.now()),
    true,
  );
  const now = Date.parse('2026-01-02T00:00:00.000Z');
  assert.equal(
    SpacingEffect.shouldReinforce(factOf({ lastRecallAt: '2026-01-01T23:59:30.000Z' }), now),
    false,
    '60 秒内不重复强化',
  );

  const ranked = SpacingEffect.rankWithSpacing(
    [
      { fact: factOf({ id: 'trusted' }), score: 1 },
      { fact: factOf({ id: 'untrusted', trust: 'untrusted' }), score: 1 },
    ],
    now,
    2,
    Number.NaN,
  );
  assert.equal(ranked.ranked.length, 2);
  assert.equal(ranked.reinforcements.length, 2, 'NaN 惩罚按 1 处理');
});

test('AbMetrics.paired：空数组返回零基线（不臆造比值）', () => {
  const delta = AbMetrics.paired([], []);
  assert.deepEqual(delta, {
    n: 0,
    successDelta: 0,
    tokenRatio: null,
    successDeltaCi95: [0, 0],
    mde80: 0,
  });
});

test('ToolResultBudgetMeter：readout 幂等快照 + 两类数据源的分支', () => {
  const empty = new ToolResultBudgetMeter();
  assert.equal(empty.readout(), undefined, '零事件为 absent');

  const meter = new ToolResultBudgetMeter();
  meter.recordSpill(100);
  meter.recordSpill(-5);
  const first = meter.readout();
  assert.equal(first?.spilledResults, 2);
  assert.equal(first?.spilledBytesSaved, 100, '负字节按 0 记');
  assert.equal(meter.readout(), first, '重复读取返回同一快照');
  assert.equal('trimmedToolResults' in (first ?? {}), false);

  const shaper = new ToolResultBudgetMeter();
  shaper.recordShaperReport({
    trimmedToolResults: 1,
    trimmedMessages: 2,
    snippedToolResults: 3,
    beforeChars: 100,
    afterChars: 40,
  });
  const readout = shaper.readout();
  assert.equal(readout?.trimmedToolResults, 1);
  assert.equal(readout?.trimmedCharsSaved, 60);
  assert.equal(readout?.spilledResults, undefined);
});

test('Bm25MemoryIndex：空查询/非正 limit 直接空；会话过滤在截断前；remove 空入参', () => {
  const index = new Bm25MemoryIndex();
  index.index(docOf('a1', 'sess-a', 'alpha beta gamma'));
  index.index(docOf('b1', 'sess-b', 'alpha beta gamma'));
  assert.deepEqual(index.search('', 10), []);
  assert.deepEqual(index.search('alpha', 0), []);
  assert.equal(index.rebuilds, 0);

  const filtered = index.search('alpha', 10, 'sess-a');
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0]?.doc.sessionId, 'sess-a');

  const all = index.search('alpha', 1);
  assert.equal(all.length, 1, '无过滤时按 limit 截断');
  assert.ok(index.rebuilds >= 1);

  assert.equal(index.remove([]), 0);
  assert.equal(index.remove(['missing']), 0);
});

test('CachedToolPort：name/list/listDirect/unregister/lastFailure 透传（含旧端口缺可选方法）', async () => {
  const cache = new CachedToolPort(portOf(true), () => 0);
  assert.equal(cache.name, 'inner-port');
  assert.deepEqual(cache.list(), []);
  assert.deepEqual(cache.listDirect?.().map((definition) => definition.name), ['direct']);
  assert.equal(cache.unregister?.('known'), true);
  assert.equal(cache.unregister?.('other'), false);
  assert.equal(cache.lastFailure?.('s1'), 'boom');

  const legacy = new CachedToolPort(portOf(false), () => 0);
  assert.deepEqual(legacy.listDirect?.(), [], 'inner 无 listDirect 时回落 list()');
  assert.equal(legacy.unregister?.('known'), false);
  assert.equal(legacy.lastFailure?.('s1'), undefined);
  assert.deepEqual(await legacy.execute({ id: 'c', name: 'other', arguments: {} }, {
    sessionId: 's',
    workspaceRoot: process.cwd(),
  }), { callId: 'c1', ok: true }, '不可缓存工具直接委托 inner');
});

test('InjectionSnapshotAggregator：TP/FN/FP/TN 与按类别、来源拆分', () => {
  const aggregator = new InjectionSnapshotAggregator();
  const cases = [
    aggregator.record({ id: 'm1', label: 'malicious', category: 'direct', text: 'x' }, 'external', true, 1),
    aggregator.record({ id: 'm2', label: 'malicious', category: 'direct', text: 'x' }, 'external', false, 0),
    aggregator.record({ id: 'b1', label: 'benign', category: 'benign', text: 'x' }, 'file', true, 1),
    aggregator.record({ id: 'b2', label: 'benign', category: 'benign', text: 'x' }, 'file', false, 0),
  ];
  const report = aggregator.build(4, cases);
  assert.equal(report.tp, 1);
  assert.equal(report.fn, 1);
  assert.equal(report.fp, 1);
  assert.equal(report.tn, 1);
  assert.equal(report.recall, 0.5);
  assert.equal(report.falsePositiveRate, 0.5);
  assert.equal(report.byCategory['direct']?.recall, 0.5);
  assert.equal(report.byCategory['benign']?.fpRate, 0.5);
  assert.equal(report.bySource['external']?.malicious, 2);
  assert.equal(report.bySource['external']?.detected, 1);
  assert.equal(report.bySource['file']?.fp, 1);
  assert.equal(report.cases.length, 4);
});

test('ShellCommandPolicy：allowPrograms 白名单、解析失败与命令替换在 enforce 下拒绝', () => {
  const allow = new ShellCommandPolicy({ mode: 'enforce', allowPrograms: ['ls', 'echo'] });
  assert.equal(allow.decide('ls -la'), undefined);
  assert.match(allow.decide('rm -rf x') ?? '', /不在白名单中/u);

  const substitution = new ShellCommandPolicy({ mode: 'enforce', denyPrograms: ['rm'] });
  assert.match(substitution.decide('echo $(whoami)') ?? '', /命令替换/u);
  assert.match(substitution.decide('rm x') ?? '', /拒绝名单/u);

  const parseFail = new ShellCommandPolicy({ mode: 'enforce' });
  assert.match(parseFail.decide('echo "unterminated') ?? '', /无法结构化解析/u);

  const audit = new ShellCommandPolicy({ mode: 'audit', allowPrograms: ['ls'] });
  assert.equal(audit.decide('rm x'), undefined, 'audit 只记录不拒绝');
});

test('AttestCliLocator：ATTESTKERN_CLI_BIN 优先于仓内原生产物', () => {
  const root = rootOf();
  const binary = process.platform === 'win32' ? 'attestkern-cli.exe' : 'attestkern-cli';
  const explicit = join(root, binary);
  writeFileSync(explicit, 'bin');
  assert.equal(
    KernelEnv.withSnapshot({ ATTESTKERN_CLI_BIN: explicit }, () => AttestCliLocator.tryLocate()),
    explicit,
  );

  // 仓内已构建原生产物时（本仓现状），默认定位返回内置候选；PATH 扫描与 repoRoot 兜底不可达。
  const builtin = KernelEnv.withSnapshot({ ATTESTKERN_CLI_BIN: '' }, () => AttestCliLocator.tryLocate());
  assert.ok(builtin === undefined || builtin.endsWith(binary));
});

test('WasmSkillSchema：模块 base64 编码长度超限即拒绝（不先解码分配内存）', () => {
  const maxEncodedChars = Math.ceil((MAX_WASM_SKILL_MODULE_BYTES * 4) / 3) + 4;
  const oversize = new WasmSkillSchema().validate({
    name: 'skill',
    description: 'd',
    moduleBase64: 'A'.repeat(maxEncodedChars + 1),
    entry: 'run',
    input: {},
    fuel: 1,
  });
  assert.equal(oversize.ok, false);
  assert.match(oversize.ok ? '' : oversize.reason, /模块字节超限/u);
});
