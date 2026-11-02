/**
 * 构建脚本：`tsc` 编译 + 复制非 TS 运行时资产。
 *
 * 为什么需要复制：内核里有若干**运行时按文件路径读取**的资产（危险命令规则 JSON、
 * Python 推理脚本、worker 入口 mjs），`tsc` 只产出 `.js/.d.ts`，不会搬运它们。
 * 缺了它们 `dist` 能编译但跑不起来（实测 `DangerousCommands` 启动即 ENOENT）。
 */
import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const srcDir = join(root, 'src');
const distDir = join(root, 'dist');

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
const copyAssets = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      copyAssets(abs);
      continue;
    }
    if (!entry.isFile() || entry.name.endsWith('.ts')) continue;
    const rel = relative(srcDir, abs);
    const target = join(distDir, rel);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(abs, target);
  }
};

copyAssets(srcDir);
console.log('[build] tsc + assets copied');
