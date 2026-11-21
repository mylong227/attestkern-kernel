/**
 * 执行证书开销探针（M14，不进 verify）。
 *
 * 用法：`npm run build && node scripts/bench/certificate.mjs [事件数]`
 * 输出：构建/证明/验证耗时与篡改矩阵结果（JSON + 人读表）。
 */
import { performance } from 'node:perf_hooks';

import { EventMerkle } from '../../dist/kernel/receipts/eventMerkle.js';
import { ExecutionCertificates } from '../../dist/kernel/receipts/executionCertificate.js';

const COUNT = Math.max(1, Number(process.argv[2] ?? 10_000));

/**
 * @param {number} seq
 * @returns {import('../../dist/contracts/ports/runtime/event.js').SessionEvent}
 */
const eventOf = (seq) => {
  const sizes = [80, 600, 1024];
  const size = sizes[seq % sizes.length];
  const type = /** @type {'assistant' | 'user'} */ (seq % 2 === 0 ? 'assistant' : 'user');
  return {
    id: `e${seq}`,
    type,
    sessionId: 'bench-cert',
    timestamp: '2026-11-06T00:00:00.000Z',
    seq,
    payload: { content: `${seq}-`.padEnd(size, 'x') },
  };
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

const events = Array.from({ length: COUNT }, (_, index) => eventOf(index + 1));

const merkleTimes = [];
let root = '';
for (let run = 0; run < 5; run += 1) {
  const started = performance.now();
  const built = EventMerkle.build(events);
  merkleTimes.push(performance.now() - started);
  root = built.root;
}

const certTimes = [];
for (let run = 0; run < 5; run += 1) {
  const started = performance.now();
  ExecutionCertificates.build({ events, issuedAt: '2026-11-06T00:00:00.000Z' });
  certTimes.push(performance.now() - started);
}
const certificate = ExecutionCertificates.build({
  events,
  issuedAt: '2026-11-06T00:00:00.000Z',
});

const proofTimes = [];
const verifyTimes = [];
const { leaves } = EventMerkle.build(events);
for (let run = 0; run < 100; run += 1) {
  const index = (run * 97) % events.length;
  const started = performance.now();
  const proof = EventMerkle.proveLeaf(leaves, index);
  proofTimes.push(performance.now() - started);
  const verifyStarted = performance.now();
  const ok =
    EventMerkle.verifyInclusion(EventMerkle.leafHash(events[index]), proof) &&
    ExecutionCertificates.verifyEventInclusion(certificate, events[index], proof);
  verifyTimes.push(performance.now() - verifyStarted);
  if (!ok) throw new Error(`包含证明失败：index=${index}`);
}

/** @type {Array<[string, (list: import('../../dist/contracts/ports/runtime/event.js').SessionEvent[]) => import('../../dist/contracts/ports/runtime/event.js').SessionEvent[]]>} */
const tamperChecks = [
  ['改内容', (list) => list.map((event, index) => (index === 3 ? { ...event, payload: { content: 'evil' } } : event))],
  ['删中间', (list) => [...list.slice(0, 5), ...list.slice(6)]],
  ['删尾', (list) => list.slice(0, -1)],
  ['换序', (list) => { const copy = [...list]; [copy[0], copy[1]] = [copy[1], copy[0]]; return copy; }],
  ['跨会话', (list) => list.map((event, index) => (index === 0 ? { ...event, sessionId: 'other' } : event))],
];
const detected = [];
for (const [name, mutate] of tamperChecks) {
  const mutated = /** @type {import('../../dist/contracts/ports/runtime/event.js').SessionEvent[]} */ (mutate(events));
  const verdict = /** @type {import('../../dist/contracts/ports/receipts/executionCertificate.js').ExecutionCertificateVerdict} */ (ExecutionCertificates.verify(mutated, certificate));
  detected.push([name, verdict.ok === false, verdict.problems.map((problem) => problem.code).join(',')]);
}
const boundCertificate = ExecutionCertificates.build({
  events,
  issuedAt: '2026-11-06T00:00:00.000Z',
  receipt: { issuerId: 'bench', receiptCount: COUNT, tailHash: '0'.repeat(64) },
});
const receiptMismatch = ExecutionCertificates.verify(events, boundCertificate, {
  receipt: { issuerId: 'bench', receiptCount: COUNT, tailHash: '1'.repeat(64) },
});

console.log(
  JSON.stringify(
    {
      events: COUNT,
      eventRoot: root.slice(0, 16),
      merkleMs: median(merkleTimes),
      certificateMs: median(certTimes),
      proofMs: median(proofTimes),
      verifyMs: median(verifyTimes),
      tamper: detected,
      receiptBindingDetected: receiptMismatch.ok === false,
    },
    null,
    2,
  ),
);
