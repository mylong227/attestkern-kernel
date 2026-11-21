/**
 * 跨仓漂移门禁（2026-11-08 巡检 §6.2 / §6.3）。
 *
 * 内核的「对外契约」横跨两类兄弟仓，本门禁把两类都收在同一条可执行判据里：
 *
 * 1. **Rust 消费仓**（真源层）：TS 内核与 Rust 内核共用 `dangerous-commands.json` 单一真源，
 *    Rust 侧 `build.rs` 直接读它。两仓 CI 互不触发——JSON 结构、`flagSets` 语义、真源路径
 *    任何一侧漂移，都要等有人手动 `cargo build` 才发现（本仓曾长期指向 M0 拆分后已不存在的路径）。
 *    判定分三层（缺一不可，逐层 fail-closed）：
 *      a. **真源形状**：JSON 可解析，`patterns` 非空，`flagSets` 每项含 command/label/all（二维数组）；
 *      b. **消费侧契约**：`build.rs` 含 `OMNI_KERNEL_SRC` 与兄弟 checkout 候选路径，
 *         `sandbox.rs` 含 `DANGEROUS_FLAG_SETS` 与 `path_contains`；
 *      c. **可执行证据**：能跑 `cargo test -p omni-core` 时必须真跑。
 * 2. **TS 应用仓**（消费层，`AppContractCheck`）：应用只能经 `src/host/kernel/` 对接面消费
 *    内核承诺面——钉定形态 / 安装一致 / 导入闭包 / extensions 影子面四条。内核侧主动核对
 *    （应用仓自己的 `kernel:check` 只能看到「已安装的包」，看不到内核工作树的最新承诺面）。
 *
 * 缺仓语义：
 *  - Rust 仓缺失 → SKIP（本地/仅内核 CI 的常态）；`OMNI_CROSS_REPO_REQUIRED=1` 时 SKIP 即失败；
 *  - TS 应用仓缺失 → SKIP（它不在内核 CI 的 checkout 列表里）；显式设了 `OMNI_APP_REPO`
 *    或 `OMNI_APP_CONTRACT_REQUIRED=1` 即失败（显式意图必须落地）。
 *
 * 用法：
 *   node scripts/crossRepoCheck.ts                     # 用默认兄弟目录探测
 *   OMNI_RUST_REPO=/path/to/omniharness node scripts/crossRepoCheck.ts
 *   OMNI_APP_REPO=/path/to/omniharness-app node scripts/crossRepoCheck.ts
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { AppContractCheck } from './lib/appContractCheck.ts';

/** 跨仓核对结果（ok / skip / fail）。 */
const STATUS = Object.freeze({ OK: 'ok', SKIP: 'skip', FAIL: 'fail' });

/** 真源在 kernel 仓内的相对路径（Rust build.rs 与 TS 侧共用）。 */
const SOURCE_RELATIVE = join('src', 'kernel', 'adapters', 'sandbox', 'dangerous-commands.json');

/** Rust 消费侧的相对路径（相对 Rust 仓根）。 */
const RUST_BUILD_RELATIVE = join('crates', 'omni-core', 'build.rs');
const RUST_SANDBOX_RELATIVE = join('crates', 'omni-core', 'src', 'sandbox.rs');

/** 判定「这是 Rust 消费仓」的探针（build.rs 是唯一入口）。 */
const RUST_PROBE_RELATIVE = RUST_BUILD_RELATIVE;

/** 判定「这是 TS 应用仓」的探针（对接面目录是唯一导入点）。 */
const APP_PROBE_RELATIVE = join('src', 'host', 'kernel');

/** cargo 执行结果（`'unavailable'` 表示工具链缺失）。 */
type CargoOutcome = { status: number; tail: string } | 'unavailable';

/** `evaluate` 注入点（单元测试可覆盖 PASS / SKIP / REQUIRED / 形状漂移 / cargo 失败 / 应用侧四条契约）。 */
type CrossRepoCheckOptions = {
  /** 内核仓根（缺省为脚本上级目录）。 */
  kernelRoot?: string;
  /** Rust 消费仓根（缺省按 `OMNI_RUST_REPO` → 兄弟目录探测）。 */
  rustRepo?: string;
  /** TS 应用仓根（缺省按 `OMNI_APP_REPO` → 兄弟目录探测）。 */
  consumerRepo?: string;
  /** Rust 仓缺失时是否失败（缺省读 `OMNI_CROSS_REPO_REQUIRED`）。 */
  required?: boolean;
  /** 应用仓缺失时是否失败（缺省读 `OMNI_APP_CONTRACT_REQUIRED`）。 */
  appRequired?: boolean;
  /** 存在性探测（测试注入）。 */
  exists?: (path: string) => boolean;
  /** 读取文本（测试注入）。 */
  readText?: (path: string) => string;
  /** cargo 执行器（测试注入）；`'unavailable'` 表示工具链缺失。 */
  runCargo?: (rustRepo: string) => CargoOutcome;
};

/** `evaluate` 内部归一后的注入设置（可选注入已全部落定缺省值）。 */
type CrossRepoCheckSettings = {
  kernelRoot: string;
  exists: (path: string) => boolean;
  readText: (path: string) => string;
  runCargo: (rustRepo: string) => CargoOutcome;
  required: boolean;
  appRequired: boolean;
  rustRepo?: string;
  consumerRepo?: string;
};

/** 单层/整体核对结果（status：ok / skip / fail；problems 机读问题码；notes 人读备注）。 */
type CrossRepoCheckResult = { status: string; problems: string[]; notes: string[] };

/**
 * 跨仓漂移门禁（Rust 真源层 + TS 消费层）。
 *
 * 依赖以 options 注入，单元测试可在临时目录里覆盖 PASS / SKIP / REQUIRED / 形状漂移 /
 * cargo 失败 / 应用侧四条契约，不需要真实 Rust 工具链或真实应用仓。
 */
export class CrossRepoCheck {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('CrossRepoCheck 是纯静态类，禁止实例化');
  }

  /**
   * 执行核对（Rust 真源层 + TS 消费层）。
   *
   * @param options 注入点，形状见 `CrossRepoCheckOptions`。
   * @returns 核对结果（status / problems / notes）。
   */
  static evaluate(options: CrossRepoCheckOptions = {}): CrossRepoCheckResult {
    const settings = {
      kernelRoot: resolve(options.kernelRoot ?? resolve(import.meta.dirname, '..')),
      exists: options.exists ?? ((path) => existsSync(path)),
      readText: options.readText ?? ((path) => readFileSync(path, 'utf8')),
      runCargo: options.runCargo ?? CrossRepoCheck.cargoRunner,
      required: options.required ?? process.env['OMNI_CROSS_REPO_REQUIRED'] === '1',
      appRequired: options.appRequired ?? process.env['OMNI_APP_CONTRACT_REQUIRED'] === '1',
      rustRepo: options.rustRepo,
      consumerRepo: options.consumerRepo,
    };
    const rust = CrossRepoCheck.evaluateRustContract(settings);
    const consumer = CrossRepoCheck.evaluateConsumerContract(settings);
    const problems = [...rust.problems, ...consumer.problems];
    const notes = [...rust.notes, ...consumer.notes];
    if (rust.status === STATUS.FAIL || consumer.status === STATUS.FAIL) {
      return { status: STATUS.FAIL, problems, notes };
    }
    if (rust.status === STATUS.SKIP && consumer.status === STATUS.SKIP) {
      return { status: STATUS.SKIP, problems: [], notes };
    }
    return { status: STATUS.OK, problems, notes };
  }

  /**
   * Rust 真源层：形状 / 消费侧契约 / cargo 证据。
   *
   * @param settings 归一后的注入设置，形状见 `CrossRepoCheckSettings`。
   * @returns 本层核对结果。
   */
  static evaluateRustContract(settings: CrossRepoCheckSettings): CrossRepoCheckResult {
    const problems = [];
    const notes = [];
    const rustRepo = CrossRepoCheck.resolveRustRepo(
      settings.kernelRoot,
      settings.rustRepo,
      settings.exists,
    );
    if (rustRepo === undefined) {
      const reason = `未找到 Rust 消费仓（OMNI_RUST_REPO 或兄弟目录 ${CrossRepoCheck.rustSiblingHint(settings.kernelRoot)}）`;
      if (settings.required) {
        return { status: STATUS.FAIL, problems: [`跨仓门禁被要求执行但${reason}`], notes };
      }
      return { status: STATUS.SKIP, problems: [], notes: [`SKIP —— ${reason}`] };
    }
    notes.push(`Rust 消费仓：${rustRepo}`);

    const sourcePath = join(settings.kernelRoot, SOURCE_RELATIVE);
    if (!settings.exists(sourcePath)) {
      problems.push(`内核真源缺失：${sourcePath}`);
      return { status: STATUS.FAIL, problems, notes };
    }
    const source = CrossRepoCheck.checkSource(settings.readText(sourcePath), problems);
    if (source !== undefined) {
      notes.push(`真源：patterns=${String(source.patterns)} / flagSets=${String(source.flagSets)}`);
    }

    const buildPath = join(rustRepo, RUST_BUILD_RELATIVE);
    const sandboxPath = join(rustRepo, RUST_SANDBOX_RELATIVE);
    if (!settings.exists(buildPath) || !settings.exists(sandboxPath)) {
      problems.push(`Rust 消费仓缺少消费侧文件：${buildPath} 或 ${sandboxPath}`);
    } else {
      const build = settings.readText(buildPath);
      const sandbox = settings.readText(sandboxPath);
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

    const cargo = settings.runCargo(rustRepo);
    if (cargo === 'unavailable') {
      const detail = '未找到 cargo：跳过可执行证据（Rust 判据未跑）';
      if (settings.required) {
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
   * TS 消费层：应用仓四条契约（委托 `AppContractCheck`，判据实现只有一份）。
   *
   * @param settings 归一后的注入设置，形状见 `CrossRepoCheckSettings`。
   * @returns 本层核对结果。
   */
  static evaluateConsumerContract(settings: CrossRepoCheckSettings): CrossRepoCheckResult {
    const consumerRepo = CrossRepoCheck.resolveConsumerRepo(
      settings.kernelRoot,
      settings.consumerRepo,
      settings.exists,
    );
    if (consumerRepo === undefined) {
      const reason = `未找到 TS 应用仓（OMNI_APP_REPO 或兄弟目录 ${CrossRepoCheck.consumerSiblingHint(settings.kernelRoot)}）`;
      const explicit = process.env['OMNI_APP_REPO'];
      if (settings.appRequired || (explicit !== undefined && explicit !== '')) {
        return { status: STATUS.FAIL, problems: [`应用契约被要求核对但${reason}`], notes: [] };
      }
      return { status: STATUS.SKIP, problems: [], notes: [`SKIP —— ${reason}`] };
    }
    const result = AppContractCheck.evaluate({
      kernelRoot: settings.kernelRoot,
      appRoot: consumerRepo,
      exists: settings.exists,
      readText: settings.readText,
    });
    return { status: result.status, problems: result.problems, notes: result.notes };
  }

  /**
   * 校验单一真源形状（与 Rust build.rs 的消费面一致）。
   *
   * @param text JSON 文本。
   * @param problems 问题收集器（原地追加）。
   * @returns 合法时返回计数；非法时 undefined。
   */
  static checkSource(text: string, problems: string[]): { patterns: number; flagSets: number } | undefined {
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
   * 解析 Rust 消费仓根：显式入参 → `OMNI_RUST_REPO` → 兄弟目录。
   *
   * @param kernelRoot 内核仓根。
   * @param explicit 显式路径。
   * @param exists 存在性探测。
   * @returns 含 `crates/omni-core/build.rs` 的目录；找不到时 undefined。
   */
  static resolveRustRepo(kernelRoot: string, explicit: string | undefined, exists: (path: string) => boolean): string | undefined {
    const candidates = [];
    if (explicit !== undefined && explicit !== '') candidates.push(resolve(explicit));
    const fromEnv = process.env['OMNI_RUST_REPO'];
    if (fromEnv !== undefined && fromEnv !== '') candidates.push(resolve(fromEnv));
    candidates.push(resolve(kernelRoot, '..', 'omniharness'));
    candidates.push(resolve(kernelRoot, '..', 'OmniHarness'));
    return candidates.find((candidate) => exists(join(candidate, RUST_PROBE_RELATIVE)));
  }

  /**
   * 解析 TS 应用仓根：显式入参 → `OMNI_APP_REPO` → 兄弟目录。
   *
   * 探针 = `src/host/kernel/` 目录（应用对接面是唯一导入点；只看 package.json 会把
   * 任何 Node 仓当成应用）。
   *
   * @param kernelRoot 内核仓根。
   * @param explicit 显式路径。
   * @param exists 存在性探测。
   * @returns 含 `src/host/kernel` 的目录；找不到时 undefined。
   */
  static resolveConsumerRepo(kernelRoot: string, explicit: string | undefined, exists: (path: string) => boolean): string | undefined {
    const candidates = [];
    if (explicit !== undefined && explicit !== '') candidates.push(resolve(explicit));
    const fromEnv = process.env['OMNI_APP_REPO'];
    if (fromEnv !== undefined && fromEnv !== '') candidates.push(resolve(fromEnv));
    candidates.push(resolve(kernelRoot, '..', 'omniharness-app'));
    candidates.push(resolve(kernelRoot, '..', 'OmniHarness-app'));
    return candidates.find((candidate) => exists(join(candidate, APP_PROBE_RELATIVE)));
  }

  /**
   * 兄弟目录提示（Rust 仓，错误信息用）。
   * @param kernelRoot 内核仓根。
   * @returns 期望的兄弟目录绝对路径。
   */
  static rustSiblingHint(kernelRoot: string): string {
    return resolve(kernelRoot, '..', 'omniharness');
  }

  /**
   * 兄弟目录提示（TS 应用仓，错误信息用）。
   * @param kernelRoot 内核仓根。
   * @returns 期望的兄弟目录绝对路径。
   */
  static consumerSiblingHint(kernelRoot: string): string {
    return resolve(kernelRoot, '..', 'omniharness-app');
  }

  /**
   * 默认 cargo 执行器（有界超时；工具链缺失时返回 'unavailable'）。
   * @param rustRepo Rust 仓根。
   * @returns 结果（`'unavailable'` 表示工具链缺失）。
   */
  static cargoRunner(rustRepo: string): CargoOutcome {
    const probe = spawnSync('cargo', ['--version'], { encoding: 'utf8', timeout: 10_000 });
    if (probe.error !== undefined) {
      return 'unavailable';
    }
    const run = spawnSync('cargo', ['test', '-p', 'omni-core', '--quiet'], {
      cwd: rustRepo,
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
   * @returns 退出码（0 绿/跳过，1 红）。
   */
  static run(): number {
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
   * @returns 直接执行返回 true。
   */
  static isMain(): boolean {
    if (process.argv[1] === undefined) return false;
    return resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  }
}

if (CrossRepoCheck.isMain()) {
  process.exit(CrossRepoCheck.run());
}
