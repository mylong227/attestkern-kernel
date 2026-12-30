/**
 * 构建脚本：`tsc` 编译 + 复制非 TS 运行时资产 + **发布承诺自检**。
 *
 * 为什么需要复制：内核里有若干**运行时按文件路径读取**的资产（危险命令规则 JSON、
 * Python 推理脚本、worker 入口 mjs），`tsc` 只产出 `.js/.d.ts`，不会搬运它们。
 * 缺了它们 `dist` 能编译但跑不起来（实测 `DangerousCommands` 启动即 ENOENT）。
 *
 * 为什么构建末尾要查 exports（2026-11-08 审计 P1）：`package.json#exports` 是发布承诺，
 * 但 `build` 过去只保证 `tsc` 成功——某条深路径的 `dist/*.js` 没产出时，本地/CI 全绿、
 * 消费者 install 后才炸。现构建结束即断言 `dist/index.js` 存在，且每条**显式** exports
 * 的 dist 目标真实存在；检查实现复用 `scripts/exportsClosure.ts` 的 `ExportsClosure.verify`
 * （同一份逻辑，不抄第三份）。`prepack` 还会再跑一次 exportsClosure（含通配检查）。
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExportsClosure } from './exportsClosure.ts';
import { ConformanceBuild } from './conformanceBuild.ts';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const srcDir = join(root, 'src');
const distDir = join(root, 'dist');
const provenance = new ConformanceBuild(root);
const inputs = provenance.inputs();

// 先清空 dist：`tsc` 不删除已移除源文件对应的旧产物，留着会把 compat/ 之类的死代码
// 一起打进 `npm pack`（实测踩过）。
rmSync(distDir, { recursive: true, force: true });

const tscBin = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
const tsc = spawnSync(process.execPath, [tscBin, '-p', 'tsconfig.json'], {
  cwd: root,
  stdio: 'inherit',
});
if (tsc.status !== 0) {
  process.exit(tsc.status ?? 1);
}

/** 递归复制 `src` 下所有非 `.ts` 文件到 `dist`（保持目录结构）。 */
const copyAssets = (dir: string): void => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const absolute = join(dir, entry.name);
    if (entry.isDirectory()) {
      copyAssets(absolute);
      continue;
    }
    if (!entry.isFile() || entry.name.endsWith('.ts')) continue;
    const target = join(distDir, relative(srcDir, absolute));
    mkdirSync(dirname(target), { recursive: true });
    cpSync(absolute, target);
  }
};

copyAssets(srcDir);

// ---- 发布承诺自检：入口 + 每条显式 exports 的 dist 目标必须真实产出 ----
if (!existsSync(join(distDir, 'index.js'))) {
  console.error('[build] 失败 —— 缺少 dist/index.js（包主入口）');
  process.exit(1);
}
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const closure = ExportsClosure.verify(root, pkg.exports);
for (const miss of closure.missingTargets) {
  console.error(`[build] exports 目标缺失：${miss.key} -> ${miss.target}`);
}
if (closure.missing > 0) {
  console.error(`[build] 失败 —— ${String(closure.missing)} 个显式 exports 目标未产出（发布承诺悬空）`);
  process.exit(1);
}

// ---- 发布承诺自检：`defaults/` 必须随包发布，且代码里引用的数据文件真实存在 ----
// 2026-12-12 CR2 M19：数据文件缺失只会在消费者启动时 fail-closed（例如新加的
// `defaults/pricing.json`），构建应当先红。口径：扫描 `builtinDefaults.json('<name>')`。
const DEFAULT_REF = /builtinDefaults\.json\(\s*['"]([^'"]+)['"]\s*\)/gu;
/** 段校验器统一入口（`ConfigSectionGuard.loadDefaults('kernel/...')`）。 */
const LOAD_DEFAULTS_REF = /loadDefaults\(\s*['"]([^'"]+)['"]/gu;
/** 直接按路径读取（`defaults/xxx.json` 字面量）。 */
const DEFAULT_PATH_REF = /defaults\/([A-Za-z0-9_./-]+)\.json/gu;
const referencedDefaults = new Set<string>();
const collectDefaultsRefs = (dir: string): void => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const absolute = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectDefaultsRefs(absolute);
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
    const text = readFileSync(absolute, 'utf8');
    for (const match of text.matchAll(DEFAULT_REF)) {
      if (match[1] !== undefined) referencedDefaults.add(match[1]);
    }
    for (const match of text.matchAll(LOAD_DEFAULTS_REF)) {
      if (match[1] !== undefined) referencedDefaults.add(match[1]);
    }
    for (const match of text.matchAll(DEFAULT_PATH_REF)) {
      if (match[1] !== undefined) referencedDefaults.add(match[1]);
    }
  }
};
collectDefaultsRefs(srcDir);
const files: readonly string[] = Array.isArray(pkg.files) ? pkg.files : [];
if (!files.includes('defaults')) {
  console.error('[build] 失败 —— package.json#files 必须包含 defaults（安装后缺数据文件会启动即炸）');
  process.exit(1);
}
const missingDefaults = [...referencedDefaults]
  .filter((name) => !existsSync(join(root, 'defaults', `${name}.json`)))
  .sort();
for (const name of missingDefaults) {
  console.error(`[build] defaults 数据缺失：defaults/${name}.json（代码已引用）`);
}
if (missingDefaults.length > 0) {
  console.error(`[build] 失败 —— ${String(missingDefaults.length)} 个被引用的 defaults 数据文件不存在`);
  process.exit(1);
}

provenance.record(inputs);
console.log(
  `[build] tsc + assets copied；dist/index.js 在；exports 显式目标 ${String(closure.explicit)} 条全部在` +
    `${closure.wildcards.length === 0 ? '' : `（通配 ${String(closure.wildcards.length)} 条待 exportsClosure 收窄）`}；` +
    `defaults 引用 ${String(referencedDefaults.size)} 个全部在位`,
);
