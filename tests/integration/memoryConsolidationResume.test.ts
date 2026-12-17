import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MemoryExtractor } from '../../src/kernel/adapters/memory/memoryExtractor.ts';
import { JsonFileKv } from '../../src/kernel/adapters/kv/jsonFileKv.ts';
import { FileLongTermMemory } from '../../src/kernel/adapters/memory/fileLongTermMemory.ts';
import { EventFactory } from '../../src/kernel/core/eventFactory.ts';
import { MemoryStackAssembler } from '../../src/kernel/config/memoryStackAssembler.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import type { ModelOutput, ModelRequest } from '../../src/contracts/ports/model/model.ts';
import { MemoryConsolidator } from '../../src/kernel/core/memory/memoryConsolidator.ts';
import { EffectExecutor } from '../../src/kernel/core/effects/effectExecutor.ts';

const cache = process.platform === 'win32' ? 'D:/CodexData/.codex/project-temp-cache/attestkern-kernel' : tmpdir();
mkdirSync(cache, { recursive: true });
const roots: string[] = [];
const rootOf = (): string => { const root = mkdtempSync(join(cache, 'memory-followup-')); roots.push(root); return root; };
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('固化取消与持久游标', () => {
  it('公开固化器缺门禁或缺目标时拒绝调用抽取器并记录失败', async () => {
    let calls = 0;
    const extractor = { name: 'guarded', consolidate: async () => { calls += 1; return 1; } };
    const records: Readonly<Record<string, unknown>>[] = [];
    const events = [new EventFactory().user('guarded', 'remember')];
    expect(await new MemoryConsolidator(extractor).runOnce('guarded', events)).toBe(0);
    expect(await new MemoryConsolidator(extractor, { target: '/memories', onEvent: record => records.push(record) }).runOnce('guarded', events)).toBe(0);
    expect(await new MemoryConsolidator(extractor, { effects: new EffectExecutor({ sandbox: { name: 'allow', check: async () => ({ allowed: true }) } }), onEvent: record => records.push(record) }).runOnce('guarded', events)).toBe(0);
    expect(calls).toBe(0); expect(records).toEqual([{ kind: 'memory-consolidation', outcome: 'failed' }, { kind: 'memory-consolidation', outcome: 'failed' }]);
  });

  it('审批与实际文件共用自定义路径，任一目标拒绝时游标和模型均不消费', async () => {
    const root = rootOf(); let calls = 0;
    const model = { name: 'guarded', generate: async () => { calls += 1; return { text: '[]' }; } };
    const config = { workspaceRoot: root, longTermMemoryPath: 'custom/facts.jsonl', memoryConsolidate: true, maxSteps: 1, model, storage: new MemoryStorage() };
    const extractor = MemoryStackAssembler.assembleMemoryStack(config, model).memoryExtractor!;
    const targets: string[] = [];
    const consolidator = new MemoryConsolidator(extractor, { effects: new EffectExecutor({ sandbox: { name: 'deny-cursor', check: async request => { targets.push(request.target); return request.target.endsWith('consolidation-cursors.json') ? { allowed: false, reason: 'cursor denied', category: 'path' } : { allowed: true }; } } }) });
    expect(await consolidator.runOnce('guarded', [new EventFactory().user('guarded', 'remember')])).toBe(0);
    expect(targets).toEqual([join(root, 'custom/facts.jsonl'), join(root, '.attestkern/longterm/memory.key'), join(root, 'custom/consolidation-cursors.json')]);
    expect(calls).toBe(0); expect(existsSync(join(root, 'custom/consolidation-cursors.json'))).toBe(false);
  });

  it('工作区外路径、相邻目录及 junction 逃逸均拒绝装配', () => {
    const root = rootOf(); const outside = rootOf();
    const base = { maxSteps: 1, model: { name: 'unused', generate: async () => ({ text: '[]' }) }, storage: new MemoryStorage() };
    for (const longTermMemoryPath of [join(outside, 'facts.jsonl'), '../facts.jsonl', `${root}-sibling/facts.jsonl`]) {
      expect(() => MemoryStackAssembler.assembleMemoryStack({ ...base, workspaceRoot: root, longTermMemoryPath }, undefined)).toThrow();
    }
    symlinkSync(outside, join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
    expect(() => MemoryStackAssembler.assembleMemoryStack({ ...base, workspaceRoot: root, longTermMemoryPath: 'escape/facts.jsonl' }, undefined)).toThrow();
    expect(() => MemoryStackAssembler.assembleMemoryStack({ ...base, workspaceRoot: root, longTermMemoryPath: 'inside.jsonl', longTermMemoryKeyFile: join(outside, 'memory.key') }, undefined)).toThrow();
  });

  it('放行实际目标后记忆与游标落入自定义目录，重复固化不会重新调用模型', async () => {
    const root = rootOf(); let calls = 0;
    const model = { name: 'guarded-writer', generate: async () => { calls += 1; return { text: '["用户偏好使用中文进行代码评审"]' }; } };
    const config = { workspaceRoot: root, longTermMemoryPath: 'custom/facts.jsonl', longTermMemoryEncryption: false, memoryConsolidate: true, maxSteps: 1, model, storage: new MemoryStorage() };
    const extractor = MemoryStackAssembler.assembleMemoryStack(config, model).memoryExtractor!;
    const targets: string[] = [];
    const effects = new EffectExecutor({ sandbox: { name: 'allow', check: async request => { targets.push(request.target); return { allowed: true }; } } });
    const consolidator = new MemoryConsolidator(extractor, { effects });
    const events = [new EventFactory().user('written', '用户偏好使用中文进行代码评审')];
    expect(await consolidator.runOnce('written', events)).toBe(1);
    expect(targets).toEqual([join(root, 'custom/facts.jsonl'), join(root, 'custom/consolidation-cursors.json')]);
    expect(readFileSync(targets[0]!, 'utf8')).toContain('用户偏好使用中文进行代码评审');
    expect(await new JsonFileKv(targets[1]!).get(`memoryConsolidationCursorV2:${JSON.stringify([targets[0], null, 'written'])}`)).toBe('1');
    expect(await consolidator.runOnce('written', events)).toBe(0); expect(calls).toBe(1);
  });
  it('真实记忆栈装配为持久长期记忆注入磁盘游标', async () => {
    const root = rootOf(); let requests = 0;
    const model = { name: 'assembled-memory', generate: async () => { requests += 1; return { text: '[]' }; } };
    const config = { workspaceRoot: root, longTermMemoryPath: join(root, 'facts.jsonl'), longTermMemoryEncryption: false, memoryConsolidate: true, maxSteps: 1, model, storage: new MemoryStorage() };
    const events = [new EventFactory().user('assembled-session', 'assembled_cursor_marker')];
    await MemoryStackAssembler.assembleMemoryStack(config, model).memoryExtractor!.consolidate(events, 'assembled-session');
    await MemoryStackAssembler.assembleMemoryStack(config, model).memoryExtractor!.consolidate(events, 'assembled-session');
    expect(requests).toBe(1);
    const key = `memoryConsolidationCursorV2:${JSON.stringify([config.longTermMemoryPath, null, 'assembled-session'])}`;
    expect(await new JsonFileKv(join(root, 'consolidation-cursors.json')).get(key)).toBe('1');
    for (const change of [{ longTermMemoryScope: 'a' }, { longTermMemoryScope: 'b' }, { longTermMemoryPath: 'other.jsonl' }]) {
      const stack = MemoryStackAssembler.assembleMemoryStack({ ...config, ...change }, model);
      await stack.memoryExtractor!.consolidate(events, 'assembled-session');
      await stack.memoryExtractor!.consolidate(events, 'assembled-session');
    }
    expect(requests).toBe(4);
  });
  it('新抽取器和新 KV 实例从磁盘游标续跑，批次未消费段不会丢失', async () => {
    const root = rootOf(); const path = join(root, 'cursor.json');
    const store = new FileLongTermMemory(join(root, 'facts.jsonl'));
    const transcripts: string[] = [];
    const model = { name: 'cursor-model', generate: async (request: ModelRequest) => { transcripts.push(JSON.stringify(request.messages)); return { text: '[]' }; } };
    const factory = new EventFactory(); const events = [factory.user('cursor-session', 'early_cursor_marker'), factory.user('cursor-session', 'late_cursor_marker')];
    await new MemoryExtractor(model, store, { cursorStore: new JsonFileKv(path) }).consolidate(events, 'cursor-session', { maxEvents: 1 });
    const restarted = new MemoryExtractor(model, store, { cursorStore: new JsonFileKv(path) });
    await restarted.consolidate(events, 'cursor-session', { maxEvents: 1 });
    await restarted.consolidate(events, 'cursor-session', { maxEvents: 1 });
    expect(transcripts).toHaveLength(2);
    expect(transcripts[0]).toContain('early_cursor_marker');
    expect(transcripts[1]).toContain('late_cursor_marker'); expect(transcripts[1]).not.toContain('early_cursor_marker');
    expect(await new JsonFileKv(path).get('memoryConsolidationCursor:cursor-session')).toBe('2');
  });

  it('模型忽略信号时取消仍释放等待，迟到结果不写事实或推进游标', async () => {
    const root = rootOf(); const path = join(root, 'cursor.json'); const controller = new AbortController();
    const store = new FileLongTermMemory(join(root, 'facts.jsonl')); let signal: AbortSignal | undefined;
    let reply: ((output: ModelOutput) => void) | undefined; let entered: (() => void) | undefined;
    const ready = new Promise<void>((resolve) => { entered = resolve; });
    const result = new Promise<ModelOutput>((resolve) => { reply = resolve; });
    const model = { name: 'cancel-model', generate: (request: ModelRequest) => { signal = request.signal; entered?.(); return result; } };
    const events = [new EventFactory().user('cancel-session', 'cancelled_extraction_marker')];
    const pending = new MemoryExtractor(model, store, { cursorStore: new JsonFileKv(path) }).consolidate(events, 'cancel-session', { signal: controller.signal });
    await ready; controller.abort('stop-memory');
    await expect(pending).rejects.toMatchObject({ name: 'CancelledError' });
    expect(signal).toBe(controller.signal);
    reply?.({ text: '["late fact must not be stored"]' }); await Promise.resolve();
    expect(store.all()).toHaveLength(0);
    expect(await new JsonFileKv(path).has('memoryConsolidationCursor:cancel-session')).toBe(false);
    let retries = 0;
    await new MemoryExtractor({ name: 'retry', generate: async () => { retries += 1; return { text: '[]' }; } }, store, { cursorStore: new JsonFileKv(path) }).consolidate(events, 'cancel-session');
    expect(retries).toBe(1);
  });
});
