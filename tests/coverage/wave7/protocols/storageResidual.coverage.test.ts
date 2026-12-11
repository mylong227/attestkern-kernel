/**
 * wave7 / cov-x：存储适配器残余分支（SqliteStorage / EncryptedStorage）。
 *
 * 全部失败面用**注入桩**：编码器/后端存储/事件体都是内存对象；SQLite 只用 `:memory:`，
 * 不碰用户目录。临时目录前缀 `attestkern-cov-x-`。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { StoragePort } from '../../../../src/contracts/ports/memory/storage/storagePort.ts';
import type { TextCodec } from '../../../../src/contracts/ports/memory/textCodec.ts';
import { EncryptedStorage } from '../../../../src/kernel/adapters/storage/encryptedStorage.ts';
import { SqliteStorage } from '../../../../src/kernel/adapters/storage/sqliteStorage.ts';

/** 身份编解码器：加解密语义与本组用例无关。 */
const identityCodec: TextCodec = {
  encode: (text: string): string => text,
  decode: (text: string): string => text,
};

/** 构造一条合法会话事件。 */
const eventOf = (id: string, seq: number, sessionId = 'sess-1'): SessionEvent => ({
  id,
  seq,
  sessionId,
  timestamp: '2026-12-06T00:00:00Z',
  type: 'user',
  payload: { content: id },
});

/** 最小后端：只有 save/load，无 listSessions / withSessionLock / append。 */
class BareBackend implements StoragePort {
  public readonly name = 'bare';
  private readonly events = new Map<string, readonly SessionEvent[]>();

  public async save(sessionId: string, events: readonly SessionEvent[]): Promise<void> {
    this.events.set(sessionId, events);
  }

  public async load(sessionId: string): Promise<readonly SessionEvent[]> {
    return this.events.get(sessionId) ?? [];
  }

  /** 直接替换某会话的后端内容（模拟被外部改写的密文）。 */
  public plant(sessionId: string, events: readonly SessionEvent[]): void {
    this.events.set(sessionId, events);
  }
}

test('SqliteStorage.save：事件体不可序列化时回滚事务并抛出（仓储仍可用）', async () => {
  const storage = new SqliteStorage(':memory:');
  try {
    const poisoned = {
      ...eventOf('bad', 0),
      payload: { big: BigInt(1) },
    } as unknown as SessionEvent;
    await assert.rejects(storage.save('sess-1', [poisoned]), TypeError);
    // 回滚后事务已结束，仓储仍能正常写读（证明没有留下半截事务）。
    await storage.save('sess-1', [eventOf('good', 0)]);
    assert.deepEqual(await storage.load('sess-1'), [eventOf('good', 0)]);
  } finally {
    storage.close();
  }
});

test('SqliteStorage：事务期间连接被关闭时 ROLLBACK 失败不掩盖原始错误', async () => {
  const storage = new SqliteStorage(':memory:');
  const poisoned = {
    ...eventOf('poison', 0),
    payload: {
      toJSON: (): unknown => {
        storage.close();
        return { content: 'poison' };
      },
    },
  } as unknown as SessionEvent;
  await assert.rejects(storage.save('sess-1', [poisoned]));
});

test('SqliteStorage.append：事务期间连接被关闭时 ROLLBACK 失败不掩盖原始错误', async () => {
  const storage = new SqliteStorage(':memory:');
  const poisoned = {
    ...eventOf('poison-append', 0),
    payload: {
      toJSON: (): unknown => {
        storage.close();
        return { content: 'poison' };
      },
    },
  } as unknown as SessionEvent;
  await assert.rejects(storage.append('sess-1', [poisoned], 0));
});

test('EncryptedStorage.append：后端不具备「原子追加 + 会话锁」时 fail-closed', async () => {
  const storage = new EncryptedStorage(new BareBackend(), identityCodec);
  await assert.rejects(storage.append('sess-1', [eventOf('a', 0)], 0), /原子追加和会话独占锁/u);
});

test('EncryptedStorage.listSessions：后端未实现列举时返回空表', async () => {
  const storage = new EncryptedStorage(new BareBackend(), identityCodec);
  assert.deepEqual(await storage.listSessions(), []);
});

test('EncryptedStorage.save：payload 缺失时拒绝封装', async () => {
  const storage = new EncryptedStorage(new BareBackend(), identityCodec);
  const malformed = { ...eventOf('a', 0), payload: undefined } as unknown as SessionEvent;
  await assert.rejects(storage.save('sess-1', [malformed]), /加密事件形状或会话归属无效/u);
});

test('EncryptedStorage.load：明文事件默认拒绝，显式迁移开关才放行', async () => {
  const backend = new BareBackend();
  const plaintext = eventOf('legacy', 0);
  backend.plant('sess-1', [plaintext]);
  const strict = new EncryptedStorage(backend, identityCodec);
  await assert.rejects(strict.load('sess-1'), /需要显式启用旧数据迁移/u);
  const migration = new EncryptedStorage(backend, identityCodec, true);
  assert.deepEqual(await migration.load('sess-1'), [plaintext]);
});
