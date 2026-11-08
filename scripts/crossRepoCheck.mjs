/**
 * 跨仓漂移门禁（2026-11-08 巡检 §6.2）：TS 内核与 Rust 内核共用的危险命令单一真源，
 * 以及 Rust 侧对该真源的读取/结构规则，必须在**同一条可执行门禁**里被核对。
 *
 * 为什么需要：`dangerous-commands.json` 是两仓共用的单一真源（Rust `build.rs` 直接读它），
 * 但两仓 CI 互不触发——JSON 结构、`flagSets` 语义、`build.rs` 的真源路径任何一侧漂移，
 * 都要等到有人手动 `cargo build` 才发现（本仓曾长期指向 M0 拆分后已不存在的路径）。
 *
 * 判定分三层（缺一不可，逐层 fail-closed）：
 *  1. **真源形状**：JSON 可解析，`patterns` 非空，`flagSets` 每项含 command/label/all（二维数组）；
 *  2. **消费侧契约**：Rust `build.rs` 含 `OMNI_KERNEL_SRC` 与兄弟 checkout 候选路径，
 *     `sandbox.rs` 含 `DANGEROUS_FLAG_SETS` 与 `path_contains`（结构规则 + 组件级路径包含）；
 *  3. **可执行证据**：能跑 `cargo test -p omni-core` 时必须真跑（Rust 结构化/路径判据在同一套测试里）。
 *
 * 缺应用仓时 SKIP（本地/仅内核 CI 的常态）；`OMNI_CROSS_REPO_REQUIRED=1` 时 SKIP 即失败（CI 跨仓 job）。
 *
 * 用法：
 *   node scripts/crossRepoCheck.mjs                     # 用默认兄弟目录探测
 *   OMNI_APP_REPO=/path/to/omniharness node scripts/crossRepoCheck.mjs
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/** 跨仓核对结果（ok / skip / fail）。 */
const STATUS = Object.freeze({ OK: 'ok', SKIP: 'skip', FAIL: 'fail' });

/** 真源在 kernel 仓内的相对路径（Rust build.rs 与 TS 侧共用）。 */
const SOURCE_RELATIVE = join('src', 'kernel', 'adapters', 'sandbox', 'dangerous-commands.json');

/** Rust 消费侧的相对路径（相对应用仓根）。 */
const RUST_BUILD_RELATIVE = join('crates', 'omni-core', 'build.rs');
const RUST_SANDBOX_RELATIVE = join('crates', 'omni-core', 'src', 'sandbox.rs');

/**
 * 跨仓漂移门禁。
 *
 * 依赖以 options 注入，单元测试可在临时目录里覆盖 PASS / SKIP / REQUIRED / 形状漂移 / cargo 失败
 * 五条路径，不需要真实 Rust 工具链。
 */
export class CrossRepoCheck {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('CrossRepoCheck 是纯静态类，禁止实例化');
  }

  /**
   * 执行核对。
   *
   * @param {object} [options] 注入点。
   * @param {string} [options.kernelRoot] 内核仓根（缺省为脚本上级目录）。
   * @param {string} [options.appRepo] 应用仓根（缺省按 `OMNI_APP_REPO` → 兄弟目录探测）。
   * @param {boolean} [options.required] 应用仓缺失时是否失败（缺省读 `OMNI_CROSS_REPO_REQUIRED`）。
   * @param {(path: string) => boolean} [options.exists] 存在性探测（测试注入）。
   * @param {(path: string) => string} [options.readText] 读取文本（测试注入）。
   * @param {(appRepo: string) => {status: number, tail: string} | 'unavailable'} [options.runCargo]
   *   cargo 执行器（测试注入）；`'unavailable'` 表示工具链缺失。
   * @returns {{status: string, problems: string[], notes: string[]}} 核对结果。
   */
  static evaluate(options = {}) {
    const kernelRoot = resolve(options.kernelRoot ?? resolve(import.meta.dirname, '..'));
    const exists = options.exists ?? ((path) => existsSync(path));
    const readText = options.readText ?? ((path) => readFileSync(path, 'utf8'));
    const runCargo = options.runCargo ?? CrossRepoCheck.cargoRunner;
    const required = options.required ?? process.env['OMNI_CROSS_REPO_REQUIRED'] === '1';
    const problems = [];
    const notes = [];

    const appRepo = CrossRepoCheck.resolveAppRepo(kernelRoot, options.appRepo, exists);
    if (appRepo === undefined) {
      const reason = `未找到应用仓（OMNI_APP_REPO 或兄弟目录 ${CrossRepoCheck.siblingHint(kernelRoot)}）`;
      if (required) {
        return { status: STATUS.FAIL, problems: [`跨仓门禁被要求执行但${reason}`], notes };
      }
      return { status: STATUS.SKIP, problems: [], notes: [`SKIP —— ${reason}`] };
    }
    notes.push(`应用仓：${appRepo}`);

    const sourcePath = join(kernelRoot, SOURCE_RELATIVE);
    if (!exists(sourcePath)) {
      problems.push(`内核真源缺失：${sourcePath}`);
      return { status: STATUS.FAIL, problems, notes };
    }
    const source = CrossRepoCheck.checkSource(readText(sourcePath), problems);
    if (source !== undefined) {
      notes.push(`真源：patterns=${String(source.patterns)} / flagSets=${String(source.flagSets)}`);
    }

    const buildPath = join(appRepo, RUST_BUILD_RELATIVE);
    const sandboxPath = join(appRepo, RUST_SANDBOX_RELATIVE);
    if (!exists(buildPath) || !exists(sandboxPath)) {
      problems.push(`应用仓缺少 Rust 消费侧文件：${buildPath} 或 ${sandboxPath}`);
    } else {
      const build = readText(buildPath);
      const sandbox = readText(sandboxPath);
      if (!build.includes('OMNI_KERNEL_SRC')) {
        problems.push('build.rs 不再支持 OMNI_KERNEL_SRC（真源覆盖入口丢失）');
      }
      if (!build.includes('omniharness-kernel')) {
        problems.push('build.rs 未包含兄弟 checkout 候选路径（omniharness-kernel）');
      }
      if (!sandbox.includes('DANGEROUS_FLAG_SETS')) {
        problems.push('sandbox.rs 未消费 DANGEROUS_FLAG_SETS（结构层规则与 TS 脱钩）');
      }
      if (!sandbox.includes('path_contains')) {
        problems.push('sandbox.rs 缺少 path_contains（组件级路径包含与 TS 脱钩）');
      }
    }
    if (problems.length > 0) {
      return { status: STATUS.FAIL, problems, notes };
    }

    const cargo = runCargo(appRepo);
    if (cargo === 'unavailable') {
      const detail = '未找到 cargo：跳过可执行证据（Rust 判据未跑）';
      if (required) {
        return { status: STATUS.FAIL, problems: [`${detail}；REQUIRED 模式下不接受`], notes };
      }
      notes.push(`SKIP —— ${detail}`);
      return { status: STATUS.SKIP, problems: [], notes };
    }
    if (cargo.status !== 0) {
      return {
        status: STATUS.FAIL,
        problems: [`cargo test -p omni-core 失败（exit=${String(cargo.status)}）：${cargo.tail}`],
        notes,
      };
    }
    notes.push('cargo test -p omni-core：通过');
    return { status: STATUS.OK, problems: [], notes };
  }

  /**
   * 校验单一真源形状（与 Rust build.rs 的消费面一致）。
   *
   * @param {string} text JSON 文本。
   * @param {string[]} problems 问题收集器（原地追加）。
   * @returns {{patterns: number, flagSets: number} | undefined} 合法时返回计数；非法时 undefined。
   */
  static checkSource(text, problems) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      problems.push('dangerous-commands.json 不是合法 JSON');
      return undefined;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      problems.push('dangerous-commands.json 顶层必须是对象');
      return undefined;
    }
    const patterns = parsed.patterns;
    if (!Array.isArray(patterns) || patterns.length === 0) {
      problems.push('dangerous-commands.json 缺非空 patterns 数组');
      return undefined;
    }
    const flagSets = parsed.flagSets;
    if (!Array.isArray(flagSets) || flagSets.length === 0) {
      problems.push('dangerous-commands.json 缺非空 flagSets 数组（Rust 结构规则无来源）');
      return undefined;
    }
    for (const [index, set] of flagSets.entries()) {
      const valid =
        set !== null &&
        typeof set === 'object' &&
        typeof set.command === 'string' &&
        set.command !== '' &&
        typeof set.label === 'string' &&
        set.label !== '' &&
        Array.isArray(set.all) &&
        set.all.length > 0 &&
        set.all.every(
          (group) => Array.isArray(group) && group.length > 0 && group.every((f) => typeof f === 'string'),
        );
      if (!valid) {
        problems.push(`dangerous-commands.json flagSets[${String(index)}] 形状不符（command/label/all）`);
        return undefined;
      }
    }
    return { patterns: patterns.length, flagSets: flagSets.length };
  }

  /**
   * 解析应用仓根：显式入参 → 环境变量 → 兄弟目录。
   *
   * @param {string} kernelRoot 内核仓根。
   * @param {string | undefined} explicit 显式路径。
   * @param {(path: string) => boolean} exists 存在性探测。
   * @returns {string | undefined} 含 crates/omni-core 的目录；找不到时 undefined。
   */
  static resolveAppRepo(kernelRoot, explicit, exists) {
    const candidates = [];
    if (explicit !== undefined && explicit !== '') candidates.push(resolve(explicit));
    const fromEnv = process.env['OMNI_APP_REPO'];
    if (fromEnv !== undefined && fromEnv !== '') candidates.push(resolve(fromEnv));
    candidates.push(resolve(kernelRoot, '..', 'omniharness'));
    return candidates.find((candidate) => exists(join(candidate, RUST_BUILD_RELATIVE)));
  }

  /**
   * 兄弟目录提示（错误信息用）。
   * @param {string} kernelRoot 内核仓根。
   * @returns {string} 期望的兄弟目录绝对路径。
   */
  static siblingHint(kernelRoot) {
    return resolve(kernelRoot, '..', 'omniharness');
  }

  /**
   * 默认 cargo 执行器（有界超时；工具链缺失时返回 'unavailable'）。
   * @param {string} appRepo 应用仓根。
   * @returns {{status: number, tail: string} | 'unavailable'} 结果。
   */
  static cargoRunner(appRepo) {
    const probe = spawnSync('cargo', ['--version'], { encoding: 'utf8', timeout: 10_000 });
    if (probe.error !== undefined) {
      return 'unavailable';
    }
    const run = spawnSync('cargo', ['test', '-p', 'omni-core', '--quiet'], {
      cwd: appRepo,
      encoding: 'utf8',
      timeout: 900_000,
    });
    if (run.error !== undefined) {
      return { status: 1, tail: run.error.message.slice(0, 300) };
    }
    const tail = `${run.stderr ?? ''}${run.stdout ?? ''}`.trim().split('\n').slice(-3).join(' / ');
    return { status: run.status ?? 1, tail: tail.slice(0, 600) };
  }

  /**
   * CLI 入口。
   * @returns {number} 退出码（0 绿/跳过，1 红）。
   */
  static run() {
    const result = CrossRepoCheck.evaluate();
    for (const note of result.notes) console.log(`[cross-repo:check] ${note}`);
    if (result.status === STATUS.FAIL) {
      console.error('[cross-repo:check] FAIL —— 跨仓契约漂移：');
      for (const problem of result.problems) console.error(`  - ${problem}`);
      return 1;
    }
    console.log(`[cross-repo:check] ${result.status === STATUS.OK ? 'OK' : 'SKIP'} —— 跨仓契约一致`);
    return 0;
  }

  /**
   * 判断本模块是否被直接执行。
   * @returns {boolean} 直接执行返回 true。
   */
  static isMain() {
    if (process.argv[1] === undefined) return false;
    return resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  }
}

if (CrossRepoCheck.isMain()) {
  process.exit(CrossRepoCheck.run());
}
