/**
 * M122 hybrid 冷启动降档的回归（R21 性能轮）。
 *
 * 被改的形态：`getHybridRepoMapContext` / `getRepoMapContextWithLsp` 的语料取用走
 * `getAsync`（内联等冷建——本仓 1675 文件实测 6.06s 阻塞首查）；纯 BM25 路径早就是
 * **stale-while-revalidate**（`get`：命中即返 / 缺失排后台重建 + 本步诚实降级）。
 * 现两处 hybrid 消费点切到同型降档。
 *
 * 本测试钉住三件事（判据 `m122-hybrid-cold-degrade`）：
 * ① 首查缺失 ⇒ **立即返回 null**（不等冷建——墙钟 <300ms，旧形态 6.06s）；
 * ② 后台重建建完 ⇒ 第二查恢复注入（与直接冷建同一检索质量）；
 * ③ LSP 路同型（同一降档语义，不再内联等冷建）。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'vitest';
import { RepoMapContextEngine } from '../../src/kernel/context/repoMap/repoMapContextEngine.ts';
import type { Embedding, EmbeddingPort } from '../../src/contracts/ports/model/embedding.ts';

/** 确定性嵌入桩（长度铺满维度）。 */
class FakeEmbedding implements EmbeddingPort {
  public readonly dim = 4;
  public readonly modelId = 'fake-model';

  public async embed(texts: readonly string[]): Promise<readonly Embedding[]> {
    return texts.map((t) => new Array<number>(this.dim).fill(t.length));
  }
}

const buildRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'omni-hybrid-degrade-'));
  for (const [rel, text] of Object.entries({
    'src/alpha.ts': 'export const ALPHA = "alpha-answer";\nexport const alphaHelper = (v: string) => v;',
    'src/beta.ts': 'export const BETA = "beta-answer";',
    'src/gamma.ts': 'export const GAMMA = "gamma-answer";',
  })) {
    const absolute = join(root, rel);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, text, 'utf8');
  }
  return root;
};

const until = async (condition: () => boolean, timeoutMs = 5_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error('until: 条件在时限内未成立');
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
};

test('m122-hybrid-cold-degrade: hybrid 首查缺失立即降档（不等冷建），后台建完自动恢复', async () => {
  const root = buildRoot();
  const engine = new RepoMapContextEngine();
  const embedding = new FakeEmbedding();
  try {
    const t0 = Date.now();
    const first = await engine.getHybridRepoMapContext(root, 'ALPHA', embedding);
    const elapsed = Date.now() - t0;
    assert.equal(first, null, '首查（无语料）必须立即降档返回 null');
    assert.ok(elapsed < 300, `首查墙钟 ${elapsed}ms —— 内联等冷建（6.06s 形态）即红`);
    // 后台重建建完 ⇒ 第二查恢复注入。
    await until(() => engine.getRepoMapContext(root, 'ALPHA') !== null);
    const second = await engine.getHybridRepoMapContext(root, 'ALPHA', embedding);
    assert.ok(second !== null, '后台建完后必须恢复注入');
    assert.ok(second.includes('alpha'), '恢复后的上下文应包含命中文件');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('m122-hybrid-cold-degrade: LSP 路同型降档（不再内联等冷建）', async () => {
  const root = buildRoot();
  const engine = new RepoMapContextEngine();
  const embedding = new FakeEmbedding();
  try {
    const t0 = Date.now();
    // LSP 路需要 LspPort——降档发生在语料取用（LSP 之前），null 即证明未等冷建。
    const first = await engine.getRepoMapContextWithLsp(root, 'ALPHA', undefined as never);
    const elapsed = Date.now() - t0;
    assert.equal(first, null, '首查（无语料）必须立即降档返回 null');
    assert.ok(elapsed < 300, `LSP 路首查墙钟 ${elapsed}ms —— 内联等冷建即红`);
    await until(() => engine.getRepoMapContext(root, 'ALPHA') !== null);
    const recovered = await engine.getHybridRepoMapContext(root, 'ALPHA', embedding);
    assert.ok(recovered !== null, '同引擎的后台建完必须恢复（语料缓存共享）');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
