import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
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

  it('view 目录列清单；空目录标记；根目录 view 列顶层', async () => {
    const { tool } = makeTool();
    await tool.handle(call({ command: 'create', path: '/d/x.md', file_text: 'x' }));
    const listed = await tool.handle(call({ command: 'view', path: '/d' }));
    expect(listed.ok).toBe(true);
    expect(listed.output).toBe('x.md');
    const missing = await tool.handle(call({ command: 'view', path: '/nope' }));
    expect(missing.ok).toBe(false);
    // 空目录（新建子目录后删掉其中文件）
    await tool.handle(call({ command: 'create', path: '/empty/y.md', file_text: 'y' }));
    await tool.handle(call({ command: 'delete', path: '/empty/y.md' }));
    const empty = await tool.handle(call({ command: 'view', path: '/empty' }));
    expect(empty.ok).toBe(true);
    expect(empty.output).toBe('（空目录）');
    // 不带前导 / 的相对路径同义（startsWith('/') false 分支）
    const noSlash = await tool.handle(call({ command: 'view', path: 'd/x.md' }));
    expect(noSlash.ok).toBe(true);
    expect(noSlash.output).toBe('x');
    // 混合条目：目录带 `/` 后缀 + 文件原名（isDirectory 双分支）
    await tool.handle(call({ command: 'create', path: '/d/sub/z.md', file_text: 'z' }));
    const mixed = await tool.handle(call({ command: 'view', path: '/d' }));
    expect(mixed.ok).toBe(true);
    expect(mixed.output).toBe('sub/\nx.md');
    // 根路径本身 fail-closed（rel==='' 视为越界——记忆根不由模型直接枚举）
    const rootView = await tool.handle(call({ command: 'view', path: '/' }));
    expect(rootView.ok).toBe(false);
  });

  it('参数卫语句全绿：path 必填 / 非法 command / create 缺 file_text / str_replace 缺参 / insert 缺参或越界', async () => {
    const { tool } = makeTool();
    expect((await tool.handle(call({ command: 'view' }))).ok).toBe(false);          // path 必填
    expect((await tool.handle(call({ command: 'bogus', path: '/a.md' }))).ok).toBe(false); // 非法 command
    expect((await tool.handle(call({ command: 'create', path: '/a.md' }))).ok).toBe(false); // 缺 file_text
    expect((await tool.handle(call({ command: 'str_replace', path: '/a.md' }))).ok).toBe(false); // 缺 old/new
    expect((await tool.handle(call({ command: 'insert', path: '/a.md' }))).ok).toBe(false); // 缺 insert_text
    await tool.handle(call({ command: 'create', path: '/a.md', file_text: 'one' }));
    expect((await tool.handle(call({ command: 'insert', path: '/a.md', insert_text: 'x', insert_line: -1 }))).ok).toBe(false); // 行号非法
    expect((await tool.handle(call({ command: 'insert', path: '/a.md', insert_text: 'x', insert_line: 99 }))).ok).toBe(false); // 行号越界
    // 对目录 str_replace/insert 视作「文件不存在」
    await tool.handle(call({ command: 'create', path: '/sub/inner.md', file_text: 'x' }));
    expect((await tool.handle(call({ command: 'str_replace', path: '/sub', old_str: 'a', new_str: 'b' }))).ok).toBe(false);
    expect((await tool.handle(call({ command: 'insert', path: '/sub', insert_text: 'x', insert_line: 0 }))).ok).toBe(false);
  });

  it('delete/rename 的存在性卫语句；rename 越界目标 fail-closed', async () => {
    const { tool } = makeTool();
    expect((await tool.handle(call({ command: 'delete', path: '/ghost.md' }))).ok).toBe(false);
    expect((await tool.handle(call({ command: 'rename', path: '/ghost.md', new_path: '/n.md' }))).ok).toBe(false);
    await tool.handle(call({ command: 'create', path: '/r.md', file_text: 'r' }));
    expect((await tool.handle(call({ command: 'rename', path: '/r.md' }))).ok).toBe(false);      // 缺 new_path
    expect((await tool.handle(call({ command: 'rename', path: '/r.md', new_path: '/../evil' }))).ok).toBe(false); // 越界（OmniError → ErrorMessageText.of 的 instanceof 分支）
    expect((await tool.handle(call({ command: 'rename', path: '/r.md', new_path: '/out/x.md' }))).ok).toBe(true); // 目标目录自动建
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

  it('非 Error 抛出物走 String(error)；非法游标回 0；available 单条件 false', async () => {
    // 抛非 Error（字符串）
    const stringThrower: MemoryExtractorPort = {
      name: 'str',
      consolidate: async () => {
        throw 'boom-string';
      },
    };
    const store = new Map<string, string>();
    const consolidator = new MemoryConsolidator(stringThrower, {
      load: async () => store.get('cur') ?? '',
      save: async (v) => void store.set('cur', v),
    });
    expect(await consolidator.runOnce('s', fakeEvents(2))).toBe(0);
    expect(store.has('cur')).toBe(false); // 游标不动
    // 非法游标（负数/非数字）回 0 重新消费
    store.set('cur', '-5');
    const { extractor, batches } = makeExtractor();
    const consolidator2 = new MemoryConsolidator(extractor, {
      load: async () => store.get('cur') ?? '',
      save: async (v) => void store.set('cur', v),
    });
    expect(await consolidator2.runOnce('s', fakeEvents(2))).toBe(2);
    expect(batches[0]).toHaveLength(2);
    // available：只缺 cursorStorage
    const onlyExtractor = new MemoryConsolidator(makeExtractor().extractor, undefined);
    expect(onlyExtractor.available).toBe(false);
    const onlyStorage = new MemoryConsolidator(undefined, {
      load: async () => '',
      save: async () => undefined,
    });
    expect(onlyStorage.available).toBe(false);
  });
});
