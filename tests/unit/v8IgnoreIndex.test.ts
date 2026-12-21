import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { GateScriptLoader } from './gateScriptLoader.ts';

interface Index {
  unindexedCount(): number;
  run(update: boolean): number;
}

const withIndex = async (exercise: (root: string, index: Index) => void): Promise<void> => {
  const { V8IgnoreIndex } = await GateScriptLoader.load<{ V8IgnoreIndex: new (root: string) => Index }>(
    process.cwd(), 'scripts/v8IgnoreIndex.ts',
  );
  const root = mkdtempSync(join(tmpdir(), 'ignore-review-'));
  try {
    mkdirSync(join(root, 'src'));
    mkdirSync(join(root, 'defaults'));
    exercise(root, new V8IgnoreIndex(root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const review = {
  file: 'src/probe.ts', line: 1, directive: '/* v8 ignore next */', target: 'const value = 1;',
  owner: 'src', category: 'platform', evidence: '平台选择的分支', removeWhen: '平台矩阵覆盖后移除',
};

test('覆盖豁免按内容绑定，只允许已复核的同一目标随行号移动', async () => {
  await withIndex((root, index) => {
    const source = join(root, review.file);
    writeFileSync(join(root, 'defaults/v8-ignore-index.json'), JSON.stringify([review]));
    writeFileSync(source, [review.directive, review.target].join('\r\n'));
    assert.equal(index.unindexedCount(), 0);
    writeFileSync(source, ['', review.directive, review.target].join('\n'));
    assert.ok(index.unindexedCount() > 0);
    assert.equal(index.run(true), 0);
    assert.equal(index.unindexedCount(), 0);
    writeFileSync(source, ['', review.directive, 'const value = 2;'].join('\n'));
    assert.ok(index.unindexedCount() > 0);
    assert.equal(index.run(true), 1);
    writeFileSync(source, ['', '/* v8 ignore next 2 */', review.target, 'const other = 2;'].join('\n'));
    assert.ok(index.unindexedCount() > 0);
  });
});

test('重复、缺少依据或移除条件、未闭合的覆盖豁免均被拒绝', async () => {
  await withIndex((root, index) => {
    const source = join(root, review.file);
    const path = join(root, 'defaults/v8-ignore-index.json');
    writeFileSync(source, [review.directive, review.target].join('\n'));
    for (const bad of [null, [], [null], [review, review], [{ ...review, owner: 'other' }],
      [{ ...review, removeWhen: '' }], [{ ...review, evidence: 'tests/**/probe*.test.ts' }]]) {
      writeFileSync(path, JSON.stringify(bad));
      assert.ok(index.unindexedCount() > 0);
    }
    writeFileSync(path, '[]');
    writeFileSync(source, '/* v8 ignore start */\n' + review.target);
    assert.ok(index.unindexedCount() > 0);
    writeFileSync(source, '/* v8 ignore stop */');
    assert.ok(index.unindexedCount() > 0);
  });
});
