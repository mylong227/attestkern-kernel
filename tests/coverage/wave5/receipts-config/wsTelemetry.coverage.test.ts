/**
 * 覆盖补测：`src/kernel/transport/wsConnection/wsConnection.ts`（RFC6455 连接生命周期）
 * 与 `src/kernel/governance/telemetry/jsonlRuntimeTelemetry.ts`（哈希链遥测 sink）。
 *
 * WS 面用**注入式假 socket**（EventEmitter + 记录写出的字节）覆盖协议边缘，不出网：
 *  - 分片重组 / 续帧无起点 / 分片途中新数据帧 / 二进制与非数据 opcode / 非法 UTF-8；
 *  - 控制帧：ping→pong、pong 静默、close、分片控制帧、超长控制帧、未知控制 opcode；
 *  - 掩码位与角色（服务端收未掩码即 1002）、半帧、首包 `initial` + `flush`；
 *  - 背压队列（入队、drain 冲刷、超上限即断）、关闭幂等、`end()` 抛错回落 `destroy()`。
 *
 * 遥测面覆盖 no-op 旁路、`path`/`dir` 目标、跨重启续链，以及 `verify` 的每条断链分支。
 * 临时目录前缀 `attestkern-cov-s-`。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { afterAll, test } from 'vitest';

import { WsConnection } from '../../../../src/kernel/transport/wsConnection/wsConnection.ts';
import { JsonlRuntimeTelemetry } from '../../../../src/kernel/governance/telemetry/jsonlRuntimeTelemetry.ts';
import { AuditChainFieldGuard } from '../../../../src/kernel/receipts/auditChainFieldGuard.ts';
import { DurableJsonlAppender } from '../../../../src/kernel/util/durableJsonlAppender.ts';
import { HashChain } from '../../../../src/kernel/receipts/hashChain.ts';
import type { RuntimeTelemetryInput } from '../../../../src/contracts/ports/runtime/runtimeTelemetry/runtimeTelemetryInput.ts';

/** 临时目录（afterAll 统一清理）。 */
const dirs: string[] = [];
const workspace = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-s-'));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

/**
 * 假 socket：只实现 `WsConnection` 用到的 surface（write/end/destroy/on/once/emit）。
 * `writeResult=false` 模拟内核写缓冲已满（触发背压）。
 */
class FakeSocket extends EventEmitter {
  /** 已写出的字节（按序，含 end 的尾帧）。 */
  public readonly written: Buffer[] = [];
  /** `write` 的返回值（false = 背压）。 */
  public writeResult = true;
  /** `end()` 是否抛错（验证 close 回落 destroy）。 */
  public endThrows = false;
  /** `destroy()` 次数。 */
  public destroyed = 0;
  /** `end()` 次数。 */
  public ended = 0;

  public write(chunk: Buffer): boolean {
    this.written.push(Buffer.from(chunk));
    return this.writeResult;
  }

  public end(chunk?: Buffer): void {
    if (this.endThrows) throw new Error('end boom');
    this.ended += 1;
    if (chunk !== undefined) this.written.push(Buffer.from(chunk));
  }

  public destroy(): void {
    this.destroyed += 1;
  }

  /** 投递入站字节。 */
  public deliver(chunk: Buffer): void {
    this.emit('data', chunk);
  }

  /** 写出字节拼接。 */
  public outbound(): Buffer {
    return Buffer.concat(this.written);
  }

  /** 最后一笔写出的字节。 */
  public last(): Buffer {
    return this.written.at(-1) ?? Buffer.alloc(0);
  }
}

/** 造一个服务端角色的连接（入站帧必须掩码）。 */
const serve = (socket: FakeSocket, initial?: Buffer): WsConnection =>
  initial === undefined
    ? new WsConnection(socket as unknown as Duplex)
    : new WsConnection(socket as unknown as Duplex, undefined, 'server', initial);

/** 造一个服务端视角的**掩码**帧（可控制 FIN / opcode）。 */
const maskedFrame = (opcode: number, payload: Buffer, fin = true): Buffer => {
  const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
  const body = Buffer.alloc(payload.length);
  for (let index = 0; index < payload.length; index += 1) {
    body[index] = (payload[index] ?? 0) ^ (mask[index % 4] ?? 0);
  }
  const lead = Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | Math.min(payload.length, 126)]);
  let header = lead;
  if (payload.length >= 126 && payload.length < 65_536) {
    lead[1] = 0x80 | 126;
    const extended = Buffer.alloc(2);
    extended.writeUInt16BE(payload.length, 0);
    header = Buffer.concat([lead, extended]);
  } else if (payload.length >= 65_536) {
    lead[1] = 0x80 | 127;
    const extended = Buffer.alloc(8);
    extended.writeBigUInt64BE(BigInt(payload.length), 0);
    header = Buffer.concat([lead, extended]);
  }
  return Buffer.concat([header, mask, body]);
};

/** 关闭帧的 opcode / 状态码。 */
const closeInfoOf = (frame: Buffer): { readonly opcode: number; readonly code: number } => ({
  opcode: frame[0] ?? 0,
  code: frame.length >= 4 ? frame.readUInt16BE(2) : 0,
});

test('WsConnection：accept key 向量、发送与关闭的生命周期', () => {
  assert.equal(
    WsConnection.webSocketAcceptKey('dGhlIHNhbXBsZSBub25jZQ=='),
    's3pPLMBiTxaQ9kYGzzhZRbK+xOo=',
  );
  const socket = new FakeSocket();
  const connection = serve(socket);
  assert.equal(connection.authorization, undefined);
  let closes = 0;
  connection.onClose = () => {
    closes += 1;
  };
  connection.send('hi');
  assert.equal(socket.last()[0], 0x81);
  connection.close();
  assert.equal(closes, 1);
  assert.deepEqual(closeInfoOf(socket.last()), { opcode: 0x88, code: 0 });
  connection.send('after-close');
  assert.equal(socket.written.length, 2, '关闭后 send 直接丢弃');
  connection.close();
  assert.equal(closes, 1, 'close 幂等');
});

test('WsConnection：initial 首包在 flush 后交付；空缓冲 flush 是 no-op', () => {
  const socket = new FakeSocket();
  const connection = serve(socket, maskedFrame(0x1, Buffer.from('boot')));
  const received: string[] = [];
  connection.onMessage = (text) => {
    received.push(text);
  };
  connection.flush();
  assert.deepEqual(received, ['boot']);
  const empty = new FakeSocket();
  const emptyConnection = serve(empty, Buffer.alloc(0));
  let count = 0;
  emptyConnection.onMessage = () => {
    count += 1;
  };
  emptyConnection.flush();
  assert.equal(count, 0);
});

test('WsConnection：分片文本重组，分片间可穿插 ping/pong', () => {
  const socket = new FakeSocket();
  const connection = serve(socket);
  const received: string[] = [];
  connection.onMessage = (text) => {
    received.push(text);
  };
  socket.deliver(maskedFrame(0x1, Buffer.from('he'), false));
  socket.deliver(maskedFrame(0x9, Buffer.from('p')));
  socket.deliver(maskedFrame(0x0, Buffer.from('llo'), true));
  assert.deepEqual(received, ['hello']);
  const pong = socket.written.find((frame) => (frame[0] ?? 0) === 0x8a);
  assert.ok(pong !== undefined, 'ping 必须回 pong');
  assert.deepEqual([...(pong.subarray(2))], [...Buffer.from('p')]);
});

test('WsConnection：空文本帧不交付；半帧不进交付，补齐后交付', () => {
  const socket = new FakeSocket();
  const connection = serve(socket);
  const received: string[] = [];
  connection.onMessage = (text) => {
    received.push(text);
  };
  socket.deliver(maskedFrame(0x1, Buffer.alloc(0)));
  assert.deepEqual(received, []);
  const frame = maskedFrame(0x1, Buffer.from('split'));
  socket.deliver(frame.subarray(0, 3));
  assert.deepEqual(received, []);
  socket.deliver(frame.subarray(3));
  assert.deepEqual(received, ['split']);
});

test('WsConnection：续帧无起点 / 分片途中新数据帧 ⇒ 1002 关闭', () => {
  const orphan = new FakeSocket();
  const orphanConnection = serve(orphan);
  let orphanCloses = 0;
  orphanConnection.onClose = () => {
    orphanCloses += 1;
  };
  orphan.deliver(maskedFrame(0x0, Buffer.from('x')));
  assert.equal(orphanCloses, 1);
  assert.equal(closeInfoOf(orphan.last()).code, 1002);

  const nested = new FakeSocket();
  const nestedConnection = serve(nested);
  nestedConnection.onClose = () => undefined;
  nested.deliver(maskedFrame(0x1, Buffer.from('a'), false));
  nested.deliver(maskedFrame(0x1, Buffer.from('b'), true));
  assert.equal(closeInfoOf(nested.last()).code, 1002);
});

test('WsConnection：二进制消息 / 未知数据 opcode ⇒ 1003', () => {
  const binary = new FakeSocket();
  const binaryConnection = serve(binary);
  binaryConnection.onClose = () => undefined;
  binary.deliver(maskedFrame(0x2, Buffer.from('bin')));
  assert.equal(closeInfoOf(binary.last()).code, 1003);

  const unknown = new FakeSocket();
  const unknownConnection = serve(unknown);
  unknownConnection.onClose = () => undefined;
  unknown.deliver(maskedFrame(0x3, Buffer.from('x')));
  assert.equal(closeInfoOf(unknown.last()).code, 1003);
});

test('WsConnection：非法 UTF-8 文本 ⇒ 1007', () => {
  const socket = new FakeSocket();
  const connection = serve(socket);
  connection.onClose = () => undefined;
  socket.deliver(maskedFrame(0x1, Buffer.from([0xff, 0xfe])));
  assert.equal(closeInfoOf(socket.last()).code, 1007);
});

test('WsConnection：控制帧不得分片 / 载荷 ≤125；close / pong / 未知 opcode', () => {
  const fragmentedControl = new FakeSocket();
  const fragmented = serve(fragmentedControl);
  fragmented.onClose = () => undefined;
  fragmentedControl.deliver(maskedFrame(0x9, Buffer.from('x'), false));
  assert.equal(closeInfoOf(fragmentedControl.last()).code, 1002);

  const oversized = new FakeSocket();
  const big = serve(oversized);
  big.onClose = () => undefined;
  oversized.deliver(maskedFrame(0xa, Buffer.alloc(126)));
  assert.equal(closeInfoOf(oversized.last()).code, 1002);

  const closing = new FakeSocket();
  const closingConnection = serve(closing);
  let closes = 0;
  closingConnection.onClose = () => {
    closes += 1;
  };
  closing.deliver(maskedFrame(0x8, Buffer.from([0x03, 0xe8])));
  assert.equal(closes, 1);
  assert.equal(closeInfoOf(closing.last()).opcode, 0x88);

  const pongOnly = new FakeSocket();
  const pongConnection = serve(pongOnly);
  pongConnection.onMessage = () => undefined;
  pongOnly.deliver(maskedFrame(0xa, Buffer.from('pong')));
  assert.equal(pongOnly.written.length, 0, 'pong 无需回应');

  const unknownControl = new FakeSocket();
  const unknown = serve(unknownControl);
  unknown.onClose = () => undefined;
  unknownControl.deliver(maskedFrame(0xb, Buffer.from('x')));
  assert.equal(closeInfoOf(unknownControl.last()).code, 1003);
});

test('WsConnection：未掩码帧（服务端角色）⇒ 1002；错误后的后续字节不再处理', () => {
  const socket = new FakeSocket();
  const connection = serve(socket);
  let closes = 0;
  connection.onClose = () => {
    closes += 1;
  };
  const received: string[] = [];
  connection.onMessage = (text) => {
    received.push(text);
  };
  socket.deliver(Buffer.concat([Buffer.from([0x81, 0x02]), Buffer.from('hi')]));
  assert.equal(closes, 1);
  assert.equal(closeInfoOf(socket.last()).code, 1002);
  socket.deliver(maskedFrame(0x1, Buffer.from('late')));
  assert.deepEqual(received, [], '关闭后不再交付');
});

test('WsConnection：socket error / close 事件都收敛为一次正常关闭', () => {
  const errored = new FakeSocket();
  const errorConnection = serve(errored);
  let errorCloses = 0;
  errorConnection.onClose = () => {
    errorCloses += 1;
  };
  errored.emit('error', new Error('ECONNRESET'));
  errored.emit('close');
  assert.equal(errorCloses, 1);

  const closed = new FakeSocket();
  const closedConnection = serve(closed);
  let closedTimes = 0;
  closedConnection.onClose = () => {
    closedTimes += 1;
  };
  closed.emit('close');
  assert.equal(closedTimes, 1);
});

test('WsConnection：close 时 end() 抛错 ⇒ 回落 destroy()', () => {
  const socket = new FakeSocket();
  socket.endThrows = true;
  const connection = serve(socket);
  connection.onClose = () => undefined;
  connection.close();
  assert.equal(socket.destroyed, 1);
});

test('WsConnection：背压入队与 drain 冲刷', () => {
  const socket = new FakeSocket();
  socket.writeResult = false;
  const connection = serve(socket);
  connection.send('first');
  assert.equal(socket.written.length, 1, '首帧直写并进入背压');
  connection.send('second');
  assert.equal(socket.written.length, 1, '背压期间的帧必须入队');
  socket.writeResult = true;
  socket.emit('drain');
  assert.equal(socket.written.length, 2, 'drain 后按序冲刷');
  assert.equal(socket.last()[0], 0x81);
  // drain 后仍未恢复：再次写入返回 false ⇒ 保持背压标记，后续帧继续入队。
  socket.writeResult = false;
  connection.send('third');
  socket.writeResult = true;
  connection.send('fourth');
  assert.equal(socket.written.length, 3);
  socket.emit('drain');
  assert.equal(socket.written.length, 4);
});

test('WsConnection：发送队列超字节上限 ⇒ fail-closed 关闭', () => {
  const socket = new FakeSocket();
  socket.writeResult = false;
  const connection = serve(socket);
  let closes = 0;
  connection.onClose = () => {
    closes += 1;
  };
  connection.send('x');
  connection.send('y'.repeat(17 * 1024 * 1024));
  assert.equal(closes, 1, '超过 16 MiB 队列上限即断开慢客户端');
  assert.equal(closeInfoOf(socket.last()).opcode, 0x88);
});

test('WsConnection：分片消息总量超上限 ⇒ 1009', () => {
  const socket = new FakeSocket();
  const connection = serve(socket);
  connection.onClose = () => undefined;
  const chunk = Buffer.alloc(5 * 1024 * 1024, 0x61);
  socket.deliver(maskedFrame(0x1, chunk, false));
  socket.deliver(maskedFrame(0x0, chunk, true));
  assert.equal(closeInfoOf(socket.last()).code, 1009);
});

test('WsConnection：客户端角色 —— 入站不掩码、出站必须掩码', () => {
  const socket = new FakeSocket();
  const connection = new WsConnection(socket as unknown as Duplex, 'Bearer token', 'client');
  assert.equal(connection.authorization, 'Bearer token');
  const received: string[] = [];
  connection.onMessage = (text) => {
    received.push(text);
  };
  // 服务端帧（不掩码）：客户端角色可接受。
  socket.deliver(Buffer.concat([Buffer.from([0x81, 0x02]), Buffer.from('ok')]));
  assert.deepEqual(received, ['ok']);
  connection.send('masked');
  const frame = socket.last();
  assert.equal(frame[0], 0x81);
  assert.ok(((frame[1] ?? 0) & 0x80) !== 0, '客户端出站帧必须置掩码位');
});

/** 一条遥测观测。 */
const observationOf = (overrides: Partial<RuntimeTelemetryInput> = {}): RuntimeTelemetryInput => ({
  kind: 'cycle',
  operator: 'probe',
  configSnapshot: { limit: 3 },
  metrics: { latencyMs: 12 },
  provenance: 'production',
  ...overrides,
} as RuntimeTelemetryInput);

test('JsonlRuntimeTelemetry：未配置目标即零破坏旁路', () => {
  const sink = new JsonlRuntimeTelemetry();
  assert.equal(sink.name, 'jsonl-runtime-telemetry');
  assert.equal(sink.record(observationOf()), undefined);
  assert.deepEqual(sink.read(), []);
  assert.deepEqual(sink.verify(), { state: 'verified', ok: true, legacy: false, chainFieldsMissing: false, count: 0 });
});

test('JsonlRuntimeTelemetry：path 目标写入可读、跨实例续链、缺省 id/ts 自动补齐', () => {
  const dir = workspace();
  const path = join(dir, 'nested', 'telemetry.jsonl');
  const sink = new JsonlRuntimeTelemetry({ path });
  assert.equal(sink.record(observationOf({ id: 'fixed', ts: '2026-12-06T00:00:00.000Z' })), 1);
  assert.equal(sink.record(observationOf({ id: '', ts: '' })), 2);
  const observations = sink.read();
  assert.equal(observations.length, 2);
  assert.equal(observations[0]?.id, 'fixed');
  assert.ok((observations[1]?.id ?? '').length > 0, '空 id 由 sink 补 UUID');
  assert.ok(Number.isFinite(Date.parse(observations[1]?.ts ?? '')), '空 ts 由 sink 补当前时间');
  assert.equal(observations[1]?.operator, 'probe');

  // 跨进程重启续链：新实例从文件末尾恢复 seq/prev。
  const resumed = new JsonlRuntimeTelemetry({ path });
  assert.equal(resumed.record(observationOf({ id: 'third' })), 3);
  assert.equal(resumed.read().length, 3);
  assert.deepEqual(resumed.verify(), { state: 'verified', ok: true, legacy: false, chainFieldsMissing: false, count: 3 });
});

test('JsonlRuntimeTelemetry：dir 目标落在 runtime-telemetry.log；path 优先于 dir', () => {
  const dir = workspace();
  const sink = new JsonlRuntimeTelemetry({ dir });
  sink.record(observationOf());
  const logPath = join(dir, 'runtime-telemetry.log');
  assert.equal(JSON.parse(readFileSync(logPath, 'utf8').trim()).seq, 1);

  const explicit = join(dir, 'explicit.jsonl');
  const preferred = new JsonlRuntimeTelemetry({ dir, path: explicit });
  preferred.record(observationOf());
  assert.equal(JSON.parse(readFileSync(explicit, 'utf8').trim()).seq, 1);
});

test('JsonlRuntimeTelemetry.read：跳过空行、tombstone 与坏行', () => {
  const dir = workspace();
  const path = join(dir, 'mixed.jsonl');
  const sink = new JsonlRuntimeTelemetry({ path });
  sink.record(observationOf({ id: 'a' }));
  const tombstone = JSON.stringify({ kind: DurableJsonlAppender.TOMBSTONE_KIND, at: 'x', bytes: 1 });
  writeFileSync(path, `${readFileSync(path, 'utf8').trim()}\n\n${tombstone}\nnot-json\n`, 'utf8');
  assert.equal(sink.read().length, 1, '坏行跳过、不中断整次读取');
});

test('JsonlRuntimeTelemetry.verify：旧格式三态为 unverifiable（ok=false，不是健康）', () => {
  const dir = workspace();
  const path = join(dir, 'legacy.jsonl');
  const legacy = { id: 'a', ts: '2026-12-06T00:00:00.000Z', kind: 'cycle', operator: 'x' };
  writeFileSync(path, `${JSON.stringify(legacy)}\n`, 'utf8');
  const sink = new JsonlRuntimeTelemetry({ path });
  const report = sink.verify();
  assert.equal(report.state, 'unverifiable');
  assert.equal(report.ok, false, '不可校验不得读成健康');
  assert.equal(report.legacy, true);
  assert.equal(report.chainFieldsMissing, false);
  assert.equal(report.count, 1);
  assert.match(report.reason ?? '', /旧格式/u);
});

test('JsonlRuntimeTelemetry.verify：整表链字段被抹除 ⇒ unverifiable（不是健康，也不是 verified）', () => {
  // 攻击面（R4/p01-3）：拥有遥测写权限的角色删掉每行 seq/prev/hash（内容随便改），
  // 旧契约把这种「文件格式不可自证」的状态报成 ok:null，哨兵读成绿。
  const dir = workspace();
  const path = join(dir, 'stripped.jsonl');
  const sink = new JsonlRuntimeTelemetry({ path });
  for (const id of ['a', 'b', 'c']) sink.record(observationOf({ id }));

  const stripped = readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const row = JSON.parse(line) as Record<string, unknown>;
      delete row['seq'];
      delete row['prev'];
      delete row['hash'];
      return JSON.stringify(row);
    });
  writeFileSync(path, `${stripped.join('\n')}\n`, 'utf8');

  const report = sink.verify();
  assert.equal(report.state, 'unverifiable');
  assert.equal(report.ok, false, '不可校验绝不能是健康（哨兵不得读绿）');
  assert.equal(report.legacy, true, '整表无链字段 = 旧格式或被整体剥除（不可区分）');
  assert.equal(report.chainFieldsMissing, false);
  assert.equal(report.count, 3);
});

test('AuditChainFieldGuard：有内容必须带链字段（legacy 与部分缺失分开，均不可读成完整）', () => {
  const complete = AuditChainFieldGuard.inspect([
    { seq: 1, prev: '0'.repeat(64), hash: 'a'.repeat(64) },
    { seq: 2, prev: 'a'.repeat(64), hash: 'b'.repeat(64) },
  ]);
  assert.equal(complete.verdict.complete, true);
  assert.equal(complete.verdict.legacy, false);
  assert.equal(complete.verdict.missing, false);
  assert.equal(complete.chains[1]?.seq, 2);

  const legacy = AuditChainFieldGuard.inspect([{ id: 'a' }, { id: 'b' }]);
  assert.equal(legacy.verdict.complete, false);
  assert.equal(legacy.verdict.legacy, true, '整表无任何链字段');
  assert.equal(legacy.verdict.missing, false);
  assert.deepEqual(legacy.chains, []);

  const partial = AuditChainFieldGuard.inspect([{ seq: 1, prev: 'x', hash: 'y' }, { seq: 2 }]);
  assert.equal(partial.verdict.complete, false);
  assert.equal(partial.verdict.legacy, false);
  assert.equal(partial.verdict.missing, true);
  assert.equal(partial.verdict.problems[0]?.code, 'CHAIN_FIELDS_MISSING');
  assert.equal(partial.verdict.problems[0]?.position, 2);

  const mixedLegacy = AuditChainFieldGuard.inspect([{ id: 'a' }, { seq: 2, prev: 'x', hash: 'y' }]);
  assert.equal(mixedLegacy.verdict.legacy, false, '混格式不是旧格式');
  assert.equal(mixedLegacy.verdict.problems[0]?.code, 'CHAIN_FIELDS_ABSENT');

  // 非对象条目（坏行/`null`）同样不得被当成带链字段。
  const nonObject = AuditChainFieldGuard.inspect([null, 'garbage']);
  assert.equal(nonObject.verdict.complete, false);
  assert.equal(nonObject.verdict.legacy, true);
  assert.equal(nonObject.verdict.problems.length, 2);
});

test('JsonlRuntimeTelemetry.verify：缺链字段 / seq 错位 / prev 不符 / hash 被改 四条断链分支', () => {
  const build = (): { readonly path: string; readonly sink: JsonlRuntimeTelemetry } => {
    const dir = workspace();
    const path = join(dir, 'chain.jsonl');
    const sink = new JsonlRuntimeTelemetry({ path });
    for (const id of ['a', 'b', 'c']) sink.record(observationOf({ id }));
    return { path, sink };
  };

  const missing = build();
  const missingLines = readFileSync(missing.path, 'utf8').split('\n').filter((line) => line !== '');
  missingLines[1] = JSON.stringify({ id: 'b' });
  writeFileSync(missing.path, `${missingLines.join('\n')}\n`, 'utf8');
  const missingReport = missing.sink.verify();
  assert.equal(missingReport.ok, false);
  assert.equal(missingReport.brokenAt, 2);
  assert.equal(missingReport.state, 'broken');
  assert.equal(missingReport.chainFieldsMissing, true);
  assert.match(missingReport.reason ?? '', /链字段/u);

  const seq = build();
  const seqLines = readFileSync(seq.path, 'utf8').split('\n').filter((line) => line !== '');
  const seqEntry = JSON.parse(seqLines[1] ?? '') as Record<string, unknown>;
  seqEntry['seq'] = 9;
  seqLines[1] = JSON.stringify(seqEntry);
  writeFileSync(seq.path, `${seqLines.join('\n')}\n`, 'utf8');
  const seqReport = seq.sink.verify();
  assert.equal(seqReport.ok, false);
  assert.match(seqReport.reason ?? '', /seq 与位置不符/u);

  const prev = build();
  const prevLines = readFileSync(prev.path, 'utf8').split('\n').filter((line) => line !== '');
  const prevEntry = JSON.parse(prevLines[1] ?? '') as Record<string, unknown>;
  prevEntry['prev'] = 'f'.repeat(64);
  prevLines[1] = JSON.stringify(prevEntry);
  writeFileSync(prev.path, `${prevLines.join('\n')}\n`, 'utf8');
  const prevReport = prev.sink.verify();
  assert.equal(prevReport.ok, false);
  assert.match(prevReport.reason ?? '', /prev 与前一条 hash 不匹配/u);

  const hash = build();
  const hashLines = readFileSync(hash.path, 'utf8').split('\n').filter((line) => line !== '');
  const hashEntry = JSON.parse(hashLines[2] ?? '') as Record<string, unknown>;
  hashEntry['kind'] = 'benchmark';
  hashLines[2] = JSON.stringify(hashEntry);
  writeFileSync(hash.path, `${hashLines.join('\n')}\n`, 'utf8');
  const hashReport = hash.sink.verify();
  assert.equal(hashReport.ok, false);
  assert.match(hashReport.reason ?? '', /内容被篡改/u);
});

test('JsonlRuntimeTelemetry：末条缺链字段时不恢复链状态', () => {
  const dir = workspace();
  const path = join(dir, 'tail.jsonl');
  writeFileSync(path, `${JSON.stringify({ id: 'legacy', ts: 'x' })}\n`, 'utf8');
  const sink = new JsonlRuntimeTelemetry({ path });
  assert.equal(sink.record(observationOf({ id: 'fresh' })), 1, '旧格式尾条不参与续链');
});

test('WsConnection：入队时累加既有队列字节（多帧排队）', () => {
  const socket = new FakeSocket();
  socket.writeResult = false;
  const connection = serve(socket);
  connection.onClose = () => undefined;
  connection.send('first');
  connection.send('second');
  connection.send('third');
  assert.equal(socket.written.length, 1, '背压期间两帧都入队');
  socket.writeResult = true;
  socket.emit('drain');
  assert.equal(socket.written.length, 3, 'drain 后按序全部写出');
});

test('JsonlRuntimeTelemetry.verify：记录缺 ts 时按空串复算哈希', () => {
  const dir = workspace();
  const path = join(dir, 'no-ts.jsonl');
  const prev = HashChain.GENESIS;
  const canonical = JSON.stringify({ ts: '', seq: 1 });
  const line = JSON.stringify({
    seq: 1,
    prev,
    hash: HashChain.hash(prev, canonical, ' '),
  });
  writeFileSync(path, `${line}\n`, 'utf8');
  const sink = new JsonlRuntimeTelemetry({ path });
  assert.deepEqual(sink.verify(), { state: 'verified', ok: true, legacy: false, chainFieldsMissing: false, count: 1 });
});

test('WsConnection：未注册 onMessage 时默认空回调仍消费帧（不抛）', () => {
  const socket = new FakeSocket();
  const connection = serve(socket);
  socket.deliver(maskedFrame(0x1, Buffer.from('nobody-listens')));
  assert.equal(connection.authorization, undefined);
  assert.equal(socket.written.length, 0);
});
