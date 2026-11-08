/**
 * RepoMap 符号抽取判据（2026-11-08 审计 P2）：
 * `METHOD_RULE` 会把控制流语句（`if (...) {` 等）误当方法。这里钉住保留字被拒，
 * 以及「只新增一个 if」不会改变符号集合（增量重建的稳定性前提）。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import { RepoMap } from '../../src/kernel/context/repoMap/repoMap.ts';

const methodNames = (source: string): readonly string[] =>
  RepoMap.extractSymbols('sample.ts', source)
    .filter((node) => node.kind === 'method')
    .map((node) => node.name);

describe('RepoMap：控制流关键字不是方法（2026-11-08 审计 P2）', () => {
  test('if/for/while/switch/catch 不进入符号表', () => {
    const source = [
      'class Runner {',
      '  run() {',
      '    if (ready) {',
      '    for (const item of items) {',
      '    while (busy) {',
      '    switch (mode) {',
      '    catch (error) {',
      '  }',
      '}',
    ].join('\n');
    const names = methodNames(source);
    assert.deepEqual(names, ['run']);
    for (const keyword of ['if', 'for', 'while', 'switch', 'catch', 'try', 'else', 'do']) {
      assert.ok(!names.includes(keyword), `${keyword} 不应作为方法符号`);
    }
  });

  test('只新增一个 if 不改变符号集合（增量重建稳定性）', () => {
    const before = [
      'export class Cache {',
      '  public read(key: string) {',
      '    return key;',
      '  }',
      '}',
    ].join('\n');
    const after = [
      'export class Cache {',
      '  public read(key: string) {',
      '    if (key === "") {',
      '      return key;',
      '    }',
      '    return key;',
      '  }',
      '}',
    ].join('\n');
    const beforeSymbols = RepoMap.extractSymbols('cache.ts', before).map((node) => node.name);
    const afterSymbols = RepoMap.extractSymbols('cache.ts', after).map((node) => node.name);
    assert.deepEqual(afterSymbols, beforeSymbols);
    assert.ok(!afterSymbols.includes('if'));
  });
});
