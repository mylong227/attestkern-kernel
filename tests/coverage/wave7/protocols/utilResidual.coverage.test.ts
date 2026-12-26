/**
 * wave7 / cov-x：通用工具残余分支（AsyncChildProcess / SessionFileCodec）。
 *
 * 子进程只用当前 Node 可执行文件本身（无外部命令依赖）；失败面用「不存在的可执行名」触发。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AsyncChildProcess } from '../../../../src/kernel/util/asyncChildProcess.ts';
import { SessionFileCodec } from '../../../../src/kernel/adapters/storage/sessionFileCodec.ts';

const NODE = process.execPath;

test('AsyncChildProcess.spawnSyncAsync：启动失败走 error 事件并带回已收集输出', async () => {
  const result = await new AsyncChildProcess().spawnSyncAsync('attestkern-cov-x-no-such-binary-7f3a', ['--probe']);
  assert.notEqual(result.error, undefined);
  assert.equal(result.status, null);
  assert.equal(result.signal, null);
  assert.equal(Buffer.from(result.stdout as Buffer).length, 0);
});

test('AsyncChildProcess.spawnSyncAsync：Buffer 编码下按字节合并分片', async () => {
  const result = await new AsyncChildProcess().spawnSyncAsync(
    NODE,
    ['-e', "process.stdout.write('attestkern-cov-x'); process.stderr.write('err')"],
    { encoding: 'buffer' },
  );
  assert.equal(result.status, 0);
  assert.ok(Buffer.isBuffer(result.stdout));
  assert.ok(Buffer.isBuffer(result.stderr));
  assert.equal(result.stdout.toString('utf8'), 'attestkern-cov-x');
  assert.equal(result.stderr.toString('utf8'), 'err');
});

test('SessionFileCodec.decode：非法百分号编码原样返回（不中断列表/诊断）', () => {
  assert.equal(SessionFileCodec.decode('%E0%A4%A'), '%E0%A4%A');
  assert.equal(SessionFileCodec.decode('sess-1'), 'sess-1');
});
