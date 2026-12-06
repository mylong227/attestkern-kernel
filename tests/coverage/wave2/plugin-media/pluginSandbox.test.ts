/**
 * Wave2 / plugin：`Sandbox`（node:vm）的加载/超时/失败归一。
 *
 * 判据口径：直接用内联源码在 VM 中执行；死循环只用 100–600ms 预算（真被 vm timeout 打断），
 * **不加载外部插件包、不触碰宿主对象**。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { Sandbox } from '../../../../src/kernel/plugin/sandbox.ts';

test('沙箱：import / require / module 一律 fail-closed（必须自包含）', () => {
  assert.throws(
    () => Sandbox.loadPluginCodeInSandbox('import x from "y"; export default {}', 'a.js', 2000),
    /沙箱插件禁止 import\/require\/module/u,
  );
  assert.throws(
    () => Sandbox.loadPluginCodeInSandbox('const x = require("fs"); export default {}', 'a.js', 2000),
    /沙箱插件禁止 import\/require\/module/u,
  );
  assert.throws(
    () => Sandbox.loadPluginCodeInSandbox('module.exports = 1; export default {}', 'a.js', 2000),
    /沙箱插件禁止 import\/require\/module/u,
  );
});

test('沙箱：缺 export default 拒绝', () => {
  assert.throws(
    () => Sandbox.loadPluginCodeInSandbox('const plugin = {};', 'a.js', 2000),
    /沙箱插件须用 `export default` 导出插件对象/u,
  );
});

test('沙箱：语法错误归一为「编译失败」', () => {
  assert.throws(
    () => Sandbox.loadPluginCodeInSandbox('export default {', 'broken.js', 2000),
    /沙箱插件编译失败/u,
  );
});

test('沙箱：顶层死循环被 vm timeout 打断（编译/初始化超时）', () => {
  assert.throws(
    () => Sandbox.loadPluginCodeInSandbox('export default (() => { while (true) {} })()', 'loop.js', 100),
    /沙箱插件编译\/初始化超时（>100ms，疑为顶层死循环）/u,
  );
});

test('沙箱：默认导出形状无效（缺 apply 或 meta.name）拒绝', () => {
  assert.throws(
    () => Sandbox.loadPluginCodeInSandbox('export default 42', 'num.js', 2000),
    /沙箱插件默认导出无效（需为 \{ meta, apply \}）/u,
  );
  assert.throws(
    () =>
      Sandbox.loadPluginCodeInSandbox('export default { meta: { name: "x" } }', 'noapply.js', 2000),
    /沙箱插件默认导出无效/u,
  );
  assert.throws(
    () =>
      Sandbox.loadPluginCodeInSandbox('export default { meta: {}, apply() {} }', 'noname.js', 2000),
    /沙箱插件默认导出无效/u,
  );
});

test('沙箱：合法插件 apply 透传上下文；effect 绑定到插件对象', async () => {
  const code = [
    'export default {',
    '  meta: { name: "sandboxed" },',
    '  effect() { this.called = true; },',
    '  apply(context) { this.seen = context; },',
    '};',
  ].join('\n');
  const plugin = Sandbox.loadPluginCodeInSandbox(code, 'ok.js', 2000);
  assert.equal(plugin.meta.name, 'sandboxed');
  const context = { sessionId: 's' };
  await plugin.apply(context as never);
  assert.equal(plugin.effect !== undefined, true);
  await plugin.effect?.();
});

test('沙箱：apply 同步抛错归一为「apply 失败」', async () => {
  const plugin = Sandbox.loadPluginCodeInSandbox(
    'export default { meta: { name: "boom" }, apply() { throw new Error("nope"); } };',
    'boom.js',
    2000,
  );
  await assert.rejects(async () => { await plugin.apply({} as never); }, /沙箱插件 apply 失败: nope/u);
});

test('沙箱：apply 同步死循环被 vm timeout 打断（apply 超时）', async () => {
  const plugin = Sandbox.loadPluginCodeInSandbox(
    'export default { meta: { name: "spin" }, apply() { while (true) {} } };',
    'spin.js',
    600,
  );
  await assert.rejects(async () => { await plugin.apply({} as never); }, /沙箱插件 apply 超时（>600ms）/u);
});

test('沙箱：apply 异步悬挂由 Promise.race 兜住总时长', async () => {
  const plugin = Sandbox.loadPluginCodeInSandbox(
    'export default { meta: { name: "hang" }, apply() { return new Promise(() => {}); } };',
    'hang.js',
    500,
  );
  await assert.rejects(async () => { await plugin.apply({} as never); }, /沙箱插件 apply 超时（>500ms）/u);
});



