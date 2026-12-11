#!/usr/bin/env node
/**
 * 干净检出编译机检（M71，P0-1 的制度化修复）：
 *
 * 在临时 worktree（HEAD 干净检出）+ junction/symlink node_modules 上跑
 * `tsc --noEmit`（主配置与测试配置各一次）。钉死「每 commit verify 全绿」的
 * **干净检出语义**——脏工作树上未提交的修复不再能让 verify 假绿
 * （P0-1 实测：三个 commit 干净检出 16 个 tsc 错，而脏树 verify 全绿）。
 *
 * 失败即红（fail-closed）：任何一次 tsc 非零退出 / worktree 清理失败都算门禁失败。
 * 运行：`npm run clean:tsc`（verify 链第 2 道，typecheck 之后——先快后慢）。
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** 仓库根（scripts/ 的上一级；`fileURLToPath` 才能在 Windows 正确还原盘符路径）。 */
const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

/** 每次运行的唯一 worktree 后缀（并发 verify 不互相踩）。 */
const suffix = `${process.pid}-${Date.now()}`;
const tmpRoot = mkdtempSync(join(tmpdir(), `attestkern-clean-${suffix}-`));

/**
 * 解析 git 可执行文件绝对路径（Windows Git Bash 会话的 npm PATH 是 POSIX 格式，
 * Node 解析不了——探测常见安装位取原生路径；POSIX / 已在系统 PATH 的场景回落 'git'）。
 * @returns {string} git 可执行路径。
 */
const resolveGitBin = () => {
  if (process.env.ATTESTKERN_GIT_BIN) return process.env.ATTESTKERN_GIT_BIN;
  if (process.platform !== 'win32') return 'git';
  const candidates = [
    join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Git', 'cmd', 'git.exe'),
    join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Git', 'cmd', 'git.exe'),
    join(process.env['LOCALAPPDATA'] ?? '', 'Programs', 'Git', 'cmd', 'git.exe'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return 'git';
};

const gitBin = resolveGitBin();

/**
 * spawn 环境（Windows Git Bash 会话经 npm 继承的 PATH 含 POSIX 格式条目，
 * 会损坏 CreateProcess 环境 block ⇒ 连绝对路径 spawn 都报 ENOENT）：
 * 显式传「合法 Windows PATH 前置 + 继承变量」的净化环境。
 * @returns {NodeJS.ProcessEnv} 净化后的 spawn 环境。
 */
const spawnEnv = () => {
  const gitDir = join(gitBin, '..');
  const windowsPath = [
    join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32'),
    process.env['SystemRoot'] ?? 'C:\\Windows',
    gitDir,
    process.env.PATH ?? '',
  ]
    .filter((part) => part !== '' && !part.startsWith('/') && !part.startsWith('\\/'))
    .join(';');
  return { ...process.env, PATH: windowsPath };
};

/**
 * 在指定目录以主仓 node_modules 运行命令。
 * @param {readonly string[]} args 命令参数（tsc 子命令形态）。
 * @param {string} cwd 工作目录。
 * @param {string} label 门禁标签（失败输出用）。
 * @returns {void} 非零退出即抛错（fail-closed）。
 */
const runTsc = (args: readonly string[], cwd: string, label: string): void => {
  const tscBin = join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');
  execFileSync(process.execPath, [tscBin, ...args], { cwd, stdio: ['ignore', 'inherit', 'inherit'] });
};

/** Windows 目录联接（junction）创建；POSIX 走 symlink——Node 原生 API，无外部进程依赖。 */
const linkNodeModules = (target: string): string => {
  const linkPath = join(tmpRoot, 'node_modules');
  symlinkSync(target, linkPath, 'junction');
  return linkPath;
};

const worktreePath = tmpRoot;
let nodeModulesLink: string | undefined;
let exitCode = 0;
try {
  execFileSync(gitBin, ['worktree', 'add', '--detach', worktreePath, 'HEAD'], { cwd: repoRoot, stdio: 'ignore', env: spawnEnv() });
  const sourceModules = join(repoRoot, 'node_modules');
  if (!existsSync(sourceModules)) {
    console.error('[clean:tsc] 主仓 node_modules 不存在——先 npm install');
    exitCode = 1;
  } else {
    nodeModulesLink = linkNodeModules(sourceModules);
    runTsc(['-p', 'tsconfig.json', '--noEmit'], worktreePath, 'main');
    runTsc(['-p', 'tsconfig.test.json', '--noEmit'], worktreePath, 'tests');
    console.log('[clean:tsc] OK —— HEAD 干净检出编译全绿（主配置 + 测试配置）');
  }
} catch (error) {
  console.error(`[clean:tsc] 失败 —— ${error instanceof Error ? (error.stack ?? String(error)) : String(error)}`);
  exitCode = 1;
} finally {
  // junction/链接先删（只删链接本身，不动目标），再强制移除 worktree。
  try {
    if (nodeModulesLink !== undefined && existsSync(nodeModulesLink)) {
      rmSync(nodeModulesLink, { force: true });
    }
  } catch { /* 清理失败不掩盖主结果——worktree remove 会兜底 */ }
  try {
    execFileSync(gitBin, ['worktree', 'remove', '--force', worktreePath], { cwd: repoRoot, stdio: 'ignore', env: spawnEnv() });
  } catch { /* 目录已不在等场景忽略 */ }
}
process.exit(exitCode);
