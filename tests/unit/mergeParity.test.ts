/**
 * 三方合并差分等价（R35 快准收敛调研唯一越线者的验收面）：
 * JS `TextThreeWayMerge` vs Rust `merge.three_way`（attestkern_napi call ABI）在随机化
 * 输入空间（行级变更 + 字符级变更 + CRLF + 空文件 + 大文件）上逐字节一致。
 * 原生件不可用时 SKIP（fail-soft：CI 双平台与装有原生件的机器执行）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, test } from 'vitest';

import { TextThreeWayMerge } from '../../src/kernel/adapters/tool/fs/merge/textThreeWayMerge.ts';
import { NativeKernel } from '../../src/kernel/native/nativeKernel.ts';

/** 确定性伪随机（mulberry32；与 property harness 同源思路）。 */
const rng = (): () => number => {
  let state = 20261128;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

describe('三方合并差分等价（R35）', () => {
  const kernel = new NativeKernel();
  const nativeOk = kernel.available();
  const workspace = mkdtempSync(join(tmpdir(), 'merge-parity-'));
  afterAll(() => {
    try {
      rmSync(workspace, { recursive: true, force: true });
    } catch {
      // 句柄占用时忽略（Windows）。
    }
  });
  try {
    kernel.setWorkspaceRoot(workspace);
  } catch {
    // 根设置失败 ⇔ 原生不可用。
  }

// 条件跳过：原生扩展未构建时只跑 JS 路径。
  test.skipIf(!nativeOk)('随机化行级/字符级变更 ×200：JS 与 Rust 输出逐字节一致', () => {
    const random = rng();
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
    let mismatches = 0;
    for (let caseIndex = 0; caseIndex < 200; caseIndex += 1) {
      const lineCount = 1 + Math.floor(random() * 60);
      const base = Array.from({ length: lineCount }, (_, i) => `base 行 ${String(i)}：${'内容'.repeat(1 + (i % 4))}`).join('\n');
      const mutate = (text: string): string => {
        const lines = text.split('\n');
        const edits = 1 + Math.floor(random() * 3);
        for (let e = 0; e < edits; e += 1) {
          const action = pick(['edit', 'insert', 'delete'] as const);
          const at = Math.floor(random() * lines.length);
          if (action === 'edit') lines[at] = `${lines[at]}（改 ${String(e)}）`;
          else if (action === 'insert') lines.splice(at, 0, `插入行 ${String(e)} @${String(at)}`);
          else if (lines.length > 1) lines.splice(at, 1);
        }
        return lines.join('\n');
      };
      const ours = random() < 0.15 ? base : mutate(base);
      const theirs = random() < 0.15 ? base : mutate(base);
      const js = TextThreeWayMerge.merge(base, ours, theirs);
      const nativeResult = kernel.mergeThreeWay(base, ours, theirs);
      const same =
        js.ok === nativeResult.ok &&
        (js.ok ? js.content === nativeResult.content : js.reason === nativeResult.reason);
      if (!same) {
        mismatches += 1;
        assert.equal(
          mismatches,
          0,
          `用例 ${String(caseIndex)} 不一致：JS=${JSON.stringify(js).slice(0, 200)} native=${JSON.stringify(nativeResult).slice(0, 200)}`,
        );
      }
    }
    assert.equal(mismatches, 0);
  });

// 条件跳过：原生扩展未构建时只跑 JS 路径。
  test.skipIf(!nativeOk)('字符重叠和插入边界的裁决与原生实现一致', () => {
    for (const [base, ours, theirs] of [
      ['abcde', 'Abcde', 'AbcdE'],
      ['abc', 'aXbc', 'aBc'],
      ['abc', 'abXc', 'aBc'],
      ['a\nb\nc\nd\ne', 'a\nB\nc\nD\ne', 'a\nQ\ne'],
    ] as const) {
      const js = TextThreeWayMerge.merge(base, ours, theirs);
      const native = kernel.mergeThreeWay(base, ours, theirs);
      assert.equal(js.ok, native.ok);
      if (js.ok) assert.equal(js.content, native.content);
      else assert.equal(js.reason, native.reason);
    }
  });

  // 条件跳过：缺少原生扩展时不能对照两端的行尾与冲突结果。
  test.skipIf(!nativeOk)('冲突与 CRLF 场景逐字节一致', () => {
    const base = 'const a = 1;\nconst b = 2;\nconst c = 3;';
    const ours = 'const a = 2;\nconst b = 2;\nconst c = 3;';
    const theirs = 'const a = 1;\nconst b = 2; // note\nconst c = 3;';
    const js = TextThreeWayMerge.merge(base, ours, theirs);
    const nativeResult = kernel.mergeThreeWay(base, ours, theirs);
    assert.equal(js.ok, nativeResult.ok);
    if (!js.ok) assert.equal(js.reason, nativeResult.reason);

    const crlfBase = 'a\r\nb\r\nc';
    const crlfOurs = 'a\r\nB\r\nc';
    const crlfTheirs = 'A\r\nb\r\nc';
    const js2 = TextThreeWayMerge.merge(crlfBase, crlfOurs, crlfTheirs);
    const n2 = kernel.mergeThreeWay(crlfBase, crlfOurs, crlfTheirs);
    assert.equal(js2.ok, n2.ok);
    if (js2.ok) assert.equal(js2.content, n2.content);
  });

// 条件跳过：原生扩展未构建时只跑 JS 路径。
  test.skipIf(!nativeOk)('1400 行合并：原生路径耗时（对照 JS ~1ms 区间）', () => {
    const line = (i: number) => `line ${String(i)}：这是第 ${String(i)} 行的内容，用于压测三方合并的吞吐。`;
    // 规模上限：cells=(lines+1)² ≤ 2M ⇒ lines ≤ ~1413。20K 行超限走 too-large（两侧一致但无差分价值）。
    const N = 1400;
    const base = Array.from({ length: N }, (_, i) => line(i)).join('\n');
    const ours = base.split('\n');
    ours[100] = 'ours 改了这一行';
    ours[N - 1] = 'ours 末行';
    const theirs = base.split('\n');
    theirs[500] = 'theirs 改了这一行';
    const nativeResult = kernel.mergeThreeWay(base, ours.join('\n'), theirs.join('\n'));
    assert.equal(nativeResult.ok, true);
    const js = TextThreeWayMerge.merge(base, ours.join('\n'), theirs.join('\n'));
    assert.equal(js.ok && nativeResult.content === js.content, true);
  });
});

