/**
 * M47 校准单元 sidecar 增量规划器：全量/增量/回退判据。
 *
 * 钉住：
 *  1. 首个快照 full；
 *  2. 前缀追加只写 delta；
 *  3. FIFO 淘汰/前缀破坏退回 full；
 *  4. 多类同时追加时 delta 覆盖各类；
 *  5. 单元完全不变时 delta 为空（调用方可去重）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CalibrationUnitsJournal } from '../../src/kernel/security/calibrationUnitsJournal.ts';
import type { CalibrationUnit } from '../../src/contracts/ports/security/calibrationUnit.ts';

const unit = (score: number, adverse: 0 | 1 = 0): CalibrationUnit => ({ score, adverse });
const units = (count: number, offset = 0): readonly CalibrationUnit[] =>
  Array.from({ length: count }, (_, index) => unit(0.1 + (offset + index) / 1000));

test('m47.journal：首个 full，前缀追加 delta，淘汰退回 full', () => {
  const journal = new CalibrationUnitsJournal();
  const base = {
    READ_ONLY: units(3),
    STATE_MUTATING: [] as readonly CalibrationUnit[],
    PRIVILEGED_ACTUATE: [] as readonly CalibrationUnit[],
  };
  const first = journal.plan('s1', 'snap-1', base);
  assert.equal(first.mode, 'full');
  assert.equal(journal.hasBaseline('s1'), false, 'plan 不改变状态');
  journal.commit('s1', 'snap-1', base);
  assert.equal(journal.hasBaseline('s1'), true);

  const appended = {
    ...base,
    READ_ONLY: [...base.READ_ONLY, unit(0.9)],
  };
  const second = journal.plan('s1', 'snap-2', appended);
  assert.equal(second.mode, 'delta');
  if (second.mode === 'delta') {
    assert.equal(second.baseSnapshotId, 'snap-1');
    assert.equal(second.appendedByClass.READ_ONLY?.length, 1);
  }
  journal.commit('s1', 'snap-2', appended);

  // FIFO 淘汰：首单元被替换，前缀不再成立 → full。
  const evicted = {
    ...base,
    READ_ONLY: [unit(0.2), unit(0.3), unit(0.4), unit(0.5)],
  };
  const third = journal.plan('s1', 'snap-3', evicted);
  assert.equal(third.mode, 'full');
});

test('m47.journal：多类同时追加；单元不变时 delta 为空', () => {
  const journal = new CalibrationUnitsJournal();
  const base = {
    READ_ONLY: units(2),
    STATE_MUTATING: units(1, 100),
    PRIVILEGED_ACTUATE: [] as readonly CalibrationUnit[],
  };
  journal.commit('s2', 'snap-a', base);
  const grown = {
    READ_ONLY: [...base.READ_ONLY, unit(0.7)],
    STATE_MUTATING: [...base.STATE_MUTATING, unit(0.8)],
    PRIVILEGED_ACTUATE: [unit(0.9)],
  };
  const delta = journal.plan('s2', 'snap-b', grown);
  assert.equal(delta.mode, 'delta');
  if (delta.mode === 'delta') {
    assert.equal(delta.appendedByClass.READ_ONLY?.length, 1);
    assert.equal(delta.appendedByClass.STATE_MUTATING?.length, 1);
    assert.equal(delta.appendedByClass.PRIVILEGED_ACTUATE?.length, 1);
  }

  const same = journal.plan('s2', 'snap-c', base);
  assert.equal(same.mode, 'delta');
  if (same.mode === 'delta') {
    assert.equal(Object.keys(same.appendedByClass).length, 0);
  }
  assert.equal(journal.hasBaseline('s-missing'), false);
});

test('m47.journal：会话表有上限，超出淘汰最旧（2026-12-12 CR P2-6）', () => {
  const journal = new CalibrationUnitsJournal();
  const base = {
    READ_ONLY: units(1),
    STATE_MUTATING: [] as readonly CalibrationUnit[],
    PRIVILEGED_ACTUATE: [] as readonly CalibrationUnit[],
  };
  const limit = CalibrationUnitsJournal.MAX_SESSIONS;
  for (let index = 0; index <= limit; index += 1) {
    journal.commit(`s-${String(index)}`, `snap-${String(index)}`, base);
  }
  assert.equal(journal.hasBaseline('s-0'), false, '最旧会话必须被淘汰');
  assert.equal(journal.hasBaseline(`s-${String(limit)}`), true, '最新会话保留');
  // 被淘汰的会话下次 plan 退回 full（增量规划语义仍正确）。
  assert.equal(journal.plan('s-0', 'snap-x', base).mode, 'full');
});
