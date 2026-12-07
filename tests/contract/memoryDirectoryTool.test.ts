import { mkdtempSync, readFileSync, rmSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MemoryDirectoryTool } from '../../src/kernel/adapters/tool/memory/memoryDirectoryTool.js';
import { MemoryConsolidator } from '../../src/kernel/core/memory/memoryConsolidator.js';
import type { ToolCall } from '../../src/contracts/ports/tool/tool.js';
import type { MemoryExtractorPort } from '../../src/contracts/ports/memory/memoryExtractor.js';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event.js';

/** R3：/memories 目录式记忆 + 后台固化契约。 */
describe('MemoryDirectoryTool', () => {
  const roots: string[] = [];
  const makeTool = (): { tool: MemoryDirectoryTool; root: string } => {
    const ws = mkdtempSync(join(tmpdir(), 'omni-mem-'));
    roots.push(ws);
    return { tool: new MemoryDirectoryTool(ws), root: ws };
  };

  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  const call = (args: Record<string, unknown>): ToolCall =>
    ({ id: 'c1', name: 'memory', arguments: args }) as unknown as ToolCall;

  it('create → view → str_replace → insert → rename → delete 全链', async () => {
    const { tool } = makeTool();
    const created = await tool.handle(call({ command: 'create', path: '/notes/plan.md', file_text: 'alpha\nbeta\n' }));
    expect(created.ok).toBe(true);
    const viewed = await tool.handle(call({ command: 'view', path: '/notes/plan.md' }));
    expect(viewed.ok).toBe(true);
    expect(viewed.output).toBe('alpha\nbeta\n');
    const replaced = await tool.handle(call({ command: 'str_replace', path: '/notes/plan.md', old_str: 'alpha', new_str: 'ALPHA' }));
    expect(replaced.ok).toBe(true);
    const inserted = await tool.handle(call({ command: 'insert', path: '/notes/plan.md', insert_line: 0, insert_text: 'TOP' }));
    expect(inserted.ok).toBe(true);
    expect(readFileSync(join(root0Of(tool), '.omniharness', 'longterm', 'memories', 'notes', 'plan.md'), 'utf8')).toBe('TOP\nALPHA\nbeta\n');
    const renamed = await tool.handle(call({ command: 'rename', path: '/notes/plan.md', new_path: '/notes/plan2.md' }));
    expect(renamed.ok).toBe(true);
    expect(existsSync(join(root0Of(tool), '.omniharness', 'longterm', 'memories', 'notes', 'plan.md'))).toBe(false);
    const deleted = await tool.handle(call({ command: 'delete', path: '/notes/plan2.md' }));
    expect(deleted.ok).toBe(true);
  });

  const root0Of = (tool: MemoryDirectoryTool): string => {
    // 通过 view 一个已知相对路径反推根（工具不暴露 root 字段）。
    void tool;
    return roots[0]!;
  };

  it('越界路径 fail-closed（PATH_OUTSIDE_WORKSPACE 语义）', async () => {
    const { tool } = makeTool();
    const result = await tool.handle(call({ command: 'view', path: '/../../etc/passwd' }));
    expect(result.ok).toBe(false);
    expect(result.error).toContain('越界');
  });

  it('create 已存在不覆盖；str_replace 无命中/多命中即拒；rename 目标存在即拒', async () => {
    const { tool } = makeTool();
    await tool.handle(call({ command: 'create', path: '/a.md', file_text: 'x' }));
    const dup = await tool.handle(call({ command: 'create', path: '/a.md', file_text: 'y' }));
    expect(dup.ok).toBe(false);
    await tool.handle(call({ command: 'create', path: '/dup.md', file_text: 'same same' }));
    const none = await tool.handle(call({ command: 'str_replace', path: '/dup.md', old_str: 'absent', new_str: 'z' }));
    expect(none.ok).toBe(false);
    const many = await tool.handle(call({ command: 'str_replace', path: '/dup.md', old_str: 'same', new_str: 'z' }));
    expect(many.ok).toBe(false);
    await tool.handle(call({ command: 'create', path: '/b.md', file_text: 'b' }));
    const clash = await tool.handle(call({ command: 'rename', path: '/b.md', new_path: '/a.md' }));
    expect(clash.ok).toBe(false);
  });

  it('view 目录列清单；空目录标记', async () => {
    const { tool } = makeTool();
    await tool.handle(call({ command: 'create', path: '/d/x.md', file_text: 'x' }));
    const listed = await tool.handle(call({ command: 'view', path: '/d' }));
    expect(listed.ok).toBe(true);
    expect(listed.output).toBe('x.md');
    const missing = await tool.handle(call({ command: 'view', path: '/nope' }));
    expect(missing.ok).toBe(false);
  });
});

describe('MemoryConsolidator', () => {
  const fakeEvents = (count: number): SessionEvent[] =>
    Array.from({ length: count }, (_, i) => ({
      id: `e${String(i)}`,
      sessionId: 's',
      timestamp: new Date(0).toISOString(),
      type: 'system',
      payload: { n: i },
    })) as unknown as SessionEvent[];

  const makeExtractor = (): { extractor: MemoryExtractorPort; batches: number[][] } => {
    const batches: number[][] = [];
    const extractor: MemoryExtractorPort = {
      name: 'fake',
      consolidate: async (events) => {
        batches.push(events.map((e) => (e.payload as { n: number }).n));
        return events.length;
      },
    };
    return { extractor, batches };
  };

  it('游标推进：两次 runOnce 消费不同分段，追平后 0', async () => {
    const { extractor, batches } = makeExtractor();
    const store = new Map<string, string>();
    const consolidator = new MemoryConsolidator(extractor, {
      load: async () => store.get('cur') ?? '',
      save: async (v) => void store.set('cur', v),
    });
    const events = fakeEvents(7);
    expect(await consolidator.runOnce('s', events)).toBe(7);
    expect(await consolidator.runOnce('s', events)).toBe(0);
    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(7);
  });

  it('有界：超过 MAX_EVENTS_PER_RUN 分多次消费', async () => {
    const { extractor, batches } = makeExtractor();
    const store = new Map<string, string>();
    const consolidator = new MemoryConsolidator(extractor, {
      load: async () => store.get('cur') ?? '',
      save: async (v) => void store.set('cur', v),
    });
    const events = fakeEvents(1200);
    expect(await consolidator.runOnce('s', events)).toBe(500);
    expect(await consolidator.runOnce('s', events)).toBe(500);
    expect(await consolidator.runOnce('s', events)).toBe(200);
    expect(await consolidator.runOnce('s', events)).toBe(0);
    expect(batches.map((b) => b.length)).toEqual([500, 500, 200]);
  });

  it('端口缺失 available=false 且 runOnce 恒 0（零行为）', async () => {
    const consolidator = new MemoryConsolidator(undefined, undefined);
    expect(consolidator.available).toBe(false);
    expect(await consolidator.runOnce('s', fakeEvents(3))).toBe(0);
  });

  it('固化失败 fail-soft：游标不动，下次重试同段', async () => {
    let attempts = 0;
    const extractor: MemoryExtractorPort = {
      name: 'flaky',
      consolidate: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('boom');
        return 2;
      },
    };
    const store = new Map<string, string>();
    const consolidator = new MemoryConsolidator(extractor, {
      load: async () => store.get('cur') ?? '',
      save: async (v) => void store.set('cur', v),
    });
    const events = fakeEvents(2);
    expect(await consolidator.runOnce('s', events)).toBe(0);
    expect(attempts).toBe(1);
    expect(await consolidator.runOnce('s', events)).toBe(2);
    expect(store.get('cur')).toBe('2');
  });

  it('abort 时零消费', async () => {
    const { extractor, batches } = makeExtractor();
    const consolidator = new MemoryConsolidator(extractor, {
      load: async () => '',
      save: async () => undefined,
    });
    const controller = new AbortController();
    controller.abort();
    expect(await consolidator.runOnce('s', fakeEvents(3), controller.signal)).toBe(0);
    expect(batches).toHaveLength(0);
  });
});
