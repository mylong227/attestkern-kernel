/**
 * 在新进程中采一份单步回合和工作区索引样本。运行 `node --expose-gc scripts/bench/runtimeSample.ts <dist 绝对路径>`。
 * 从指定构建目录动态加载，避免静态导入提前预热待测 SDK。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { RepoMapEnginePool } from '../../dist/kernel/context/repoMap/repoMapEnginePool.js';

type Sdk = typeof import('../../dist/index.js');
type Pool = Pick<RepoMapEnginePool, 'engine' | 'retain'>;

const memory = () => {
  assert.ok(global.gc, '请用 node --expose-gc 运行');
  global.gc();
  const { heapUsed, rss } = process.memoryUsage();
  return { heapUsed, rss };
};

class RuntimeSample {
  private readonly dist: string;

  public constructor(dist: string) {
    this.dist = dist;
  }

  public async measure(workspaceRoot: string) {
    const start = performance.now();
    const sdk: Sdk = await import(pathToFileURL(join(this.dist, 'index.js')).href);
    const importMs = performance.now() - start;
    const turns = await this.turns(sdk, workspaceRoot);
    const scenarios = process.argv.includes('--scenarios')
      ? await this.scenarios(sdk, mkdtempSync(join(workspaceRoot, 'tasks-')))
      : undefined;
    const index = await this.index(mkdtempSync(join(workspaceRoot, 'corpus-')));
    return { importMs, ...turns, scenarios, index };
  }

  private async turns(sdk: Sdk, workspaceRoot: string) {
    let calls = 0;
    const createStart = performance.now();
    const kernel = await sdk.AttestKernel.create({
      workspaceRoot,
      model: {
        name: 'bench',
        generate: async () => {
          calls += 1;
          return { text: 'ok' };
        },
      },
      storage: new sdk.MemoryStorage(),
      sandbox: new sdk.PolicySandbox({ workspaceRoot }),
      approvals: new sdk.DenyApproval(),
      config: { events: new sdk.SilentEventPort() },
      workbench: false,
      receipts: false,
      telemetry: false,
      maxSteps: 3,
    });
    try {
      const createMs = performance.now() - createStart;
      const before = memory();
      const sessions = new Set<string>();
      const times: number[] = [];
      for (let i = 0; i < 23; i += 1) {
        const start = performance.now();
        const result = await kernel.runTask('Reply with ok.');
        times.push(performance.now() - start);
        assert.equal(result.finalText, 'ok');
        assert.equal(result.steps, 1);
        assert.equal(calls, i + 1);
        sessions.add(result.sessionId);
      }
      assert.equal(sessions.size, times.length);
      return { createMs, firstMs: times[0], turnMs: times.slice(3), calls, before, after: memory() };
    } finally {
      // 两版都在下一轮事件循环预热工作区。释放前等待已排队的任务，避免串入索引计数。
      await new Promise<void>((resolve) => setImmediate(resolve));
      await kernel.close();
    }
  }

  /** 同一内核先执行独立的两步任务，再连续追加到一个会话。 */
  private async scenarios(sdk: Sdk, workspaceRoot: string) {
    let calls = 0;
    let list = false;
    const kernel = await sdk.AttestKernel.create({
      workspaceRoot,
      model: {
        name: 'bench',
        generate: async () => {
          calls += 1;
          if (!list) return { text: 'ok' };
          list = false;
          return { toolCalls: [{ id: 'list-' + calls, name: 'list_dir', arguments: { path: '.' } }] };
        },
      },
      storage: new sdk.MemoryStorage(),
      sandbox: new sdk.PolicySandbox({ workspaceRoot }),
      approvals: new sdk.RuleApproval({ rules: [{ toolName: 'list_dir', decision: 'allow' }] }),
      config: { events: new sdk.SilentEventPort() },
      workbench: false,
      receipts: false,
      telemetry: false,
      maxSteps: 3,
    });
    try {
      const multiMs: number[] = [];
      for (let i = 0; i < 11; i += 1) {
        list = true;
        const start = performance.now();
        const result = await kernel.runTask('List the current directory and reply with ok.');
        multiMs.push(performance.now() - start);
        assert.equal(result.steps, 2);
        assert.equal(result.finalText, 'ok');
        assert.equal(calls, (i + 1) * 2);
      }
      const before = memory();
      const longMs: number[] = [];
      const initial = await kernel.runTask('Reply with ok.');
      assert.equal(initial.steps, 1);
      assert.equal(initial.finalText, 'ok');
      const previousCalls = calls;
      for (let i = 1; i < 50; i += 1) {
        const start = performance.now();
        const result = await kernel.resume(initial.sessionId, 'Reply with ok.');
        longMs.push(performance.now() - start);
        assert.equal(result.sessionId, initial.sessionId);
        assert.equal(result.steps, 1);
        assert.equal(result.finalText, 'ok');
        assert.equal(calls, previousCalls + i);
      }
      return { multiMs: multiMs.slice(1), longMs: longMs.slice(-10), before, after: memory() };
    } finally {
      await kernel.close();
    }
  }

  private async index(root: string) {
    for (let i = 0; i < 24; i += 1) {
      writeFileSync(join(root, 'item' + i + '.ts'), 'export const catalogItem' + i + ' = ' + i + ';\n');
    }
    const dir = join(this.dist, 'kernel/context/repoMap');
    const entry = join(dir, 'repoMapEnginePool.js');
    // 7a1600de 在同一位置提供旧的进程级共享引擎。只调用两个版本都有的借用与释放接口。
    if (!existsSync(entry)) {
      const legacy: { RepoMapEngineProvider: Pool } =
        await import(pathToFileURL(join(dir, 'repoMapEngineProvider.js')).href);
      return this.readIndex(legacy.RepoMapEngineProvider, root);
    }
    const current: typeof import('../../dist/kernel/context/repoMap/repoMapEnginePool.js') =
      await import(pathToFileURL(entry).href);
    const shared = await this.readIndex(current.sharedRepoMapEnginePool, root);
    const separate = new current.RepoMapEnginePool();
    try {
      assert.notEqual(separate.engine(), current.sharedRepoMapEnginePool.engine());
      return { ...shared, separate: await this.readIndex(separate, root) };
    } finally {
      separate.close();
    }
  }

  private async readIndex(pool: Pool, root: string) {
    const engine = pool.engine();
    const query = () => engine.getRepoMapContext(root, 'catalogItem7', { enabled: true });
    // 两版均在首次查询时调度后台建索引，下一轮事件循环才能读取结果。
    const read = async (cold: boolean) => {
      const start = performance.now();
      if (cold) {
        assert.equal(query(), null);
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      const result = query();
      const ms = performance.now() - start;
      assert.ok(result?.includes('item7.ts'));
      return ms;
    };
    const counts = () => {
      const { hits = 0, misses = 0 } = engine.cacheStats()['CorpusIndexCache'] ?? {};
      return { hits, misses };
    };
    const initial = counts();
    const release = pool.retain(engine, root);
    const second = pool.engine();
    assert.equal(second, engine);
    const releaseSecond = pool.retain(second, root);
    try {
      const coldMs = await read(true);
      const reuseMs = await read(false);
      release();
      const retainedMs = await read(false);
      assert.deepEqual(counts(), { hits: initial.hits + 3, misses: initial.misses + 1 });
      releaseSecond();
      const reacquire = pool.retain(engine, root);
      try {
        const rebuildMs = await read(true);
        assert.deepEqual(counts(), { hits: initial.hits + 4, misses: initial.misses + 2 });
        return { coldMs, reuseMs, retainedMs, rebuildMs };
      } finally {
        reacquire();
      }
    } finally {
      release();
      releaseSecond();
    }
  }
}

const root = mkdtempSync(join(tmpdir(), 'runtime-sample-'));
try {
  const sample = await new RuntimeSample(resolve(process.argv[2] ?? 'dist')).measure(root);
  process.stdout.write(JSON.stringify(sample) + '\n');
} finally {
  rmSync(root, { recursive: true, force: true });
}
