#!/usr/bin/env node
/**
 * 迁移桥显式化（M21 Phase 2，设计见 docs/RESEARCH-2026-11C.md）：
 * 把 `package.json#exports` 的 `"./*"` 通配桥替换为**应用实际消费的显式闭包清单**。
 *
 * ## 为什么在内核仓
 *
 * 承诺面（exports）是内核的；消费闭包是应用派生的。脚本放在内核侧、以 `OMNI_APP_ROOT`
 * 指向应用仓（与 app 侧 vendorKernel.mjs 的 `OMNI_KERNEL_ROOT` 对称）——生成产物
 * （显式清单）提交进内核，应用侧 `kernel:check` 再反向校验「实际导入 ⊆ 清单」，
 * 两仓各自机检、漂移在 install/CI 期就红。
 *
 * ## 用法
 *
 *   node scripts/exportsClosure.mjs                      # 只校验：通配/条目/缺失报告（退出码 1 = 有通配或缺失）
 *   OMNI_APP_ROOT=D:\path\to\app node scripts/exportsClosure.mjs
 *                                                        # 校验 + 按应用消费闭包重写 exports（删通配、加显式条目）
 *
 * ## 规则
 *
 * - 应用侧扫描 `<app>` 下全部 ts/tsx 源文件内的 `@omniharness/kernel/<spec>` 静态导入；
 * - spec 必须以 `.js` 结尾（目录式导入 fail-closed，不猜测）；
 * - curated 子路径（embed/tools/receipts/…）与 `./package.json` 原样保留；
 * - 重写 = 删两条通配 + 逐条显式（`./<spec>` → `./dist/<spec>`），JSON 全量回写
 *   （键序保持、2 空格缩进，与手写格式一致；无变化不落盘）。
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** curated 子路径（package.json#exports 里本就显式存在的键，重写时原样保留）。 */
const CURATED_KEYS = new Set([
  '.',
  './package.json',
  './embed',
  './tools',
  './receipts',
  './sandbox',
  './governance',
  './mcp',
  './workbench',
  './workbench-view',
]);

const ROOT = resolve(process.cwd());
const PKG_PATH = join(ROOT, 'package.json');
const appRoot = process.env.OMNI_APP_ROOT === undefined ? undefined : resolve(process.env.OMNI_APP_ROOT);

/** 递归列出目录下的 .ts/.tsx 文件（跳过点目录/ node_modules/dist——`.tmp` 里可能有
 * 迁移暂存树，其 import 是历史快照不是现行消费；名字排序保证确定性）。 */
function walkSources(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist') continue;
      out.push(...walkSources(abs));
    } else if (/\.tsx?$/u.test(entry.name)) {
      out.push(abs);
    }
  }
  return out;
}

/** 从应用源码提取全部 `@omniharness/kernel/<spec>` 静态导入 spec（去重、排序）。 */
function extractAppSpecs(appRootPath) {
  const specs = new Set();
  const pattern = /(?:from|import)\s*[\s(]*['"]@omniharness\/kernel\/([^'"]+)['"]/gu;
  for (const file of walkSources(appRootPath)) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(pattern)) {
      specs.add(match[1]);
    }
  }
  return [...specs].sort();
}

/** 校验当前 exports：通配存在性 + 显式条目的 dist 文件存在性。 */
function verify(exportsMap) {
  const keys = Object.keys(exportsMap);
  const wildcards = keys.filter((key) => key.includes('*'));
  let missing = 0;
  let explicit = 0;
  for (const [key, value] of Object.entries(exportsMap)) {
    if (key.includes('*')) continue;
    const target = typeof value === 'string' ? value : value?.default;
    if (typeof target !== 'string' || !target.startsWith('./dist/')) continue;
    explicit += 1;
    if (!existsSync(join(ROOT, target.slice(2)))) {
      missing += 1;
      console.error(`  缺失 dist 产物：${key} -> ${target}`);
    }
  }
  return { wildcards, explicit, missing };
}

const pkg = JSON.parse(readFileSync(PKG_PATH, 'utf8'));
const before = verify(pkg.exports);
console.log(
  `[exports] 现状：通配 ${String(before.wildcards.length)} 条（${before.wildcards.join(', ')}），` +
    `显式 dist 条目 ${String(before.explicit)}，缺失 ${String(before.missing)}`,
);

if (appRoot === undefined) {
  const ok = before.wildcards.length === 0 && before.missing === 0;
  console.log(ok ? '[exports] 校验通过（显式闭包）' : '[exports] 校验失败（存在通配或缺失条目）');
  process.exit(ok ? 0 : 1);
}

if (!existsSync(join(appRoot, 'package.json'))) {
  console.error(`[exports] OMNI_APP_ROOT 不是包根：${appRoot}`);
  process.exit(2);
}

// 提取消费闭包（fail-closed：非 .js 结尾 / 含通配或上跳的 spec 一律拒绝，不做目录式猜测）。
const specs = extractAppSpecs(appRoot);
const bad = specs.filter((spec) => !spec.endsWith('.js') || spec.includes('*') || spec.includes('..'));
if (bad.length > 0) {
  console.error(`[exports] 非 .js / 非法 spec（拒绝生成，请先修正应用侧导入）：\n  ${bad.join('\n  ')}`);
  process.exit(2);
}

// 组装新 exports：curated 原样保留（键序不动），deep 条目按 spec 排序追加，通配删除。
const curated = {};
for (const [key, value] of Object.entries(pkg.exports)) {
  if (CURATED_KEYS.has(key) && !key.includes('*')) curated[key] = value;
}
const deep = {};
for (const spec of specs) {
  const key = `./${spec}`;
  if (Object.prototype.hasOwnProperty.call(curated, key)) continue;
  deep[key] = `./dist/${spec}`;
}
pkg.exports = { ...curated, ...deep };
const after = verify(pkg.exports);

const serialized = `${JSON.stringify(pkg, null, 2)}\n`;
const original = readFileSync(PKG_PATH, 'utf8');
if (serialized === original) {
  console.log(`[exports] 无变化（显式闭包 ${String(Object.keys(deep).length)} 条已就位）`);
  process.exit(after.wildcards.length > 0 || after.missing > 0 ? 1 : 0);
}
writeFileSync(PKG_PATH, serialized, 'utf8');
console.log(
  `[exports] 已重写：删除通配 ${String(before.wildcards.length)} 条，` +
    `显式 deep 条目 ${String(Object.keys(deep).length)} 条（来源：${appRoot}），` +
    `curated ${String(Object.keys(curated).length)} 条保留；` +
    `缺失 dist 产物 ${String(after.missing)}`,
);
if (after.wildcards.length > 0 || after.missing > 0) process.exit(1);
