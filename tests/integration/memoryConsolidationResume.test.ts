import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MemoryExtractor } from '../../src/kernel/adapters/memory/memoryExtractor.ts';
import { JsonFileKv } from '../../src/kernel/adapters/kv/jsonFileKv.ts';
import { FileLongTermMemory } from '../../src/kernel/adapters/memory/fileLongTermMemory.ts';
import { EventFactory } from '../../src/kernel/core/eventFactory.ts';
import { MemoryStackAssembler } from '../../src/kernel/config/memoryStackAssembler.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import type { ModelOutput, ModelRequest } from '../../src/contracts/ports/model/model.ts';

const cache = process.platform === 'win32' ? 'D:/CodexData/.codex/project-temp-cache/omniharness-kernel' : tmpdir();
mkdirSync(cache, { recursive: true });
const roots: string[] = [];
const rootOf = (): string => { const root = mkdtempSync(join(cache, 'memory-followup-')); roots.push(root); return root; };
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('固化取消与持久游标', () => {
  it('真实记忆栈装配为持久长期记忆注入磁盘游标', async () => {
    const root = rootOf(); let requests = 0;
    const model = { name: 'assembled-memory', generate: async () => { requests += 1; return { text: '[]' }; } };
    const config = { workspaceRoot: root, longTermMemoryPath: join(root, 'facts.jsonl'), longTermMemoryEncryption: false, memoryConsolidate: true, maxSteps: 1, model, storage: new MemoryStorage() };
    const events = [new EventFactory().user('assembled-session', 'assembled_cursor_marker')];
    await MemoryStackAssembler.assembleMemoryStack(config, model).memoryExtractor!.consolidate(events, 'assembled-session');
    await MemoryStackAssembler.assembleMemoryStack(config, model).memoryExtractor!.consolidate(events, 'assembled-session');
    expect(requests).toBe(1);
    expect(await new JsonFileKv(join(root, 'consolidation-cursors.json')).get('memoryConsolidationCursor:assembled-session')).toBe('1');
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
