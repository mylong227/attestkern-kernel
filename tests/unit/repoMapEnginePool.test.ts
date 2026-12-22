/**
 * RepoMapEnginePool 契约：实例隔离、懒构造单例、引用计数、close 幂等。
 *
 * 这些判据钉住阶段2步骤2的迁移不变量：状态归属实例（无 static shared）、
 * 测试用独立池隔离（无 reset 后门）、retain/close 语义显式。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import { RepoMapEnginePool } from '../../src/kernel/context/repoMap/repoMapEnginePool.ts';
import { RepoMapContextEngine } from '../../src/kernel/context/repoMap/repoMapContextEngine.ts';

test('引擎工厂注入且懒构造单例：首次取用时创建，此后恒同实例', () => {
  const engine = new RepoMapContextEngine();
  const factory = vi.fn(() => engine);
  const pool = new RepoMapEnginePool(factory);
  assert.equal(factory.mock.calls.length, 0, '构造池本身不得创建引擎');
  assert.equal(pool.engine(), engine);
  assert.equal(pool.engine(), engine);
  assert.equal(factory.mock.calls.length, 1, '重复取用不得重复构造');
});

test('独立池引擎互相隔离：两个池各自持有不同引擎', () => {
  const a = new RepoMapEnginePool();
  const b = new RepoMapEnginePool();
  assert.notEqual(a.engine(), b.engine());
});

test('retain 仅对本池已构造的引擎计数；外部/未构造引擎为 no-op', () => {
  const engine = new RepoMapContextEngine();
  const clear = vi.spyOn(engine, 'clear');
  const pool = new RepoMapEnginePool(() => engine);

  // 池尚未构造引擎：即便传入 undefined 也必须 no-op（旧 static 的 owned===undefined 判据）。
  const beforeConstruct = pool.retain(undefined, 'root-a');
  beforeConstruct();
  assert.equal(clear.mock.calls.length, 0);
  assert.equal(pool.engine(), engine);

  // 外部引擎：no-op。
  const foreign = new RepoMapContextEngine();
  const foreignClear = vi.spyOn(foreign, 'clear');
  const foreignRelease = pool.retain(foreign, 'root-b');
  foreignRelease();
  assert.equal(foreignClear.mock.calls.length, 0);
  assert.equal(clear.mock.calls.length, 0);
});

test('引用计数：最后一个使用者释放才 clear，单枚释放闭包幂等', () => {
  const engine = new RepoMapContextEngine();
  const clear = vi.spyOn(engine, 'clear');
  const pool = new RepoMapEnginePool(() => engine);
  pool.engine();

  const first = pool.retain(engine, 'workspace');
  const second = pool.retain(engine, 'workspace');
  const third = pool.retain(engine, 'workspace');

  first();
  second();
  assert.equal(clear.mock.calls.length, 0, '仍有使用者时不得清缓存');
  third();
  assert.equal(clear.mock.calls.length, 1);
  assert.deepEqual(clear.mock.calls[0], ['workspace']);

  // 单枚闭包重复调用不再触发 clear（幂等）。
  third();
  third();
  assert.equal(clear.mock.calls.length, 1);
});

test('不同 root 独立计数：各 root 在自身最后一个使用者离开时才清', () => {
  const engine = new RepoMapContextEngine();
  const clear = vi.spyOn(engine, 'clear');
  const pool = new RepoMapEnginePool(() => engine);
  pool.engine();

  const a = pool.retain(engine, 'root-a');
  const b = pool.retain(engine, 'root-b');
  a();
  assert.deepEqual(clear.mock.calls[0], ['root-a']);
  assert.equal(clear.mock.calls.length, 1);
  b();
  assert.deepEqual(clear.mock.calls[1], ['root-b']);
  assert.equal(clear.mock.calls.length, 2);
});

test('close 幂等：清空引用计数并硬清全部缓存，重复调用无副作用', () => {
  const engine = new RepoMapContextEngine();
  const clear = vi.spyOn(engine, 'clear');
  const pool = new RepoMapEnginePool(() => engine);
  pool.engine();

  const release = pool.retain(engine, 'root-a');
  const release2 = pool.retain(engine, 'root-b');
  pool.close();
  assert.equal(clear.mock.calls.length, 1);
  assert.deepEqual(clear.mock.calls[0], []);

  // close 后引用计数已清空：释放闭包不得再次触发 clear。
  release();
  release2();
  assert.equal(clear.mock.calls.length, 1);

  pool.close();
  assert.equal(clear.mock.calls.length, 1, 'close 幂等');
});

test('close 在未构造引擎时为 no-op（不强制创建）', () => {
  const factory = vi.fn(() => new RepoMapContextEngine());
  const pool = new RepoMapEnginePool(factory);
  pool.close();
  assert.equal(factory.mock.calls.length, 0, 'close 不得触发懒构造');
});

test('已关闭的池拒绝重新创建引擎或登记新引用，其他池仍可用', () => {
  const first = new RepoMapEnginePool();
  const second = new RepoMapEnginePool();
  const engine = first.engine();
  first.close();
  assert.throws(() => first.engine(), /已关闭/u);
  assert.throws(() => first.retain(engine, 'root'), /已关闭/u);
  assert.notEqual(second.engine(), engine);
  second.close();
});
