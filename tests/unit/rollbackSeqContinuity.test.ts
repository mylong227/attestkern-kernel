import assert from 'node:assert/strict';
import { test } from 'vitest';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../src/kernel/core/sessionRecorder.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';

test('回滚截断后新事件 seq 必须连续（resume 的 assertSequence 前提）', () => {
  const log = new AppendOnlyEventLog();
  const recorder = new SessionRecorder(log, new SilentEventPort(), 'sess-seq');
  const first = recorder.system('a');
  recorder.system('b');
  recorder.system('c');
  recorder.rewindTo(1);
  const next = recorder.system('d');
  assert.equal(next.seq, first.seq + 1, `截断后 seq 应接续，实际 ${String(next.seq)}`);
  const seqs = log.all().map((event) => event.seq);
  assert.deepEqual(seqs, [first.seq, first.seq + 1]);
});
