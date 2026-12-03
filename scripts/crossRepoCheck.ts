// Shared-policy and consumer contract checks. The in-tree rust/ workspace is the default.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { AppContractCheck } from './lib/appContractCheck.ts';

const STATUS = Object.freeze({ OK: 'ok', SKIP: 'skip', FAIL: 'fail' });

const SOURCE_RELATIVE = join('src', 'kernel', 'adapters', 'sandbox', 'dangerous-commands.json');

const RUST_BUILD_RELATIVE = join('crates', 'omni-core', 'build.rs');
const RUST_SANDBOX_RELATIVE = join('crates', 'omni-core', 'src', 'sandbox.rs');

const RUST_PROBE_RELATIVE = RUST_BUILD_RELATIVE;

const APP_PROBE_RELATIVE = join('src', 'host', 'kernel');

type CargoOutcome = { status: number; tail: string } | 'unavailable';

type CrossRepoCheckOptions = {
  kernelRoot?: string;
  rustRepo?: string;
  consumerRepo?: string;
  required?: boolean;
  appRequired?: boolean;
  exists?: (path: string) => boolean;
  readText?: (path: string) => string;
  runCargo?: (rustRepo: string) => CargoOutcome;
};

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

type CrossRepoCheckResult = { status: string; problems: string[]; notes: string[] };

export class CrossRepoCheck {
  public constructor() {
    throw new Error('CrossRepoCheck 是纯静态类，禁止实例化');
  }

  public static evaluate(options: CrossRepoCheckOptions = {}): CrossRepoCheckResult {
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

  public static evaluateRustContract(settings: CrossRepoCheckSettings): CrossRepoCheckResult {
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
    const legacySandbox = join(rustRepo, RUST_SANDBOX_RELATIVE);
    const sandboxPath = settings.exists(legacySandbox) ? legacySandbox : join(rustRepo, 'crates/omni-core/src/Sandbox.rs');
    if (!settings.exists(buildPath) || !settings.exists(sandboxPath)) {
      problems.push(`Rust 消费仓缺少消费侧文件：${buildPath} 或 ${sandboxPath}`);
    } else {
      const generator = join(rustRepo, 'crates/omni-core/build/PolicyBuild.rs');
      const build = settings.readText(buildPath) + (settings.exists(generator) ? settings.readText(generator) : '');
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

  public static evaluateConsumerContract(settings: CrossRepoCheckSettings): CrossRepoCheckResult {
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

  public static checkSource(text: string, problems: string[]): { patterns: number; flagSets: number } | undefined {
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

  public static resolveRustRepo(kernelRoot: string, explicit: string | undefined, exists: (path: string) => boolean): string | undefined {
    const candidates = [];
    if (explicit !== undefined && explicit !== '') candidates.push(resolve(explicit));
    const fromEnv = process.env['OMNI_RUST_REPO'];
    if (fromEnv !== undefined && fromEnv !== '') candidates.push(resolve(fromEnv));
    candidates.push(resolve(kernelRoot, 'rust'));
    candidates.push(resolve(kernelRoot, '..', 'omniharness'));
    candidates.push(resolve(kernelRoot, '..', 'OmniHarness'));
    return candidates.find((candidate) => exists(join(candidate, RUST_PROBE_RELATIVE)));
  }

  public static resolveConsumerRepo(kernelRoot: string, explicit: string | undefined, exists: (path: string) => boolean): string | undefined {
    const candidates = [];
    if (explicit !== undefined && explicit !== '') candidates.push(resolve(explicit));
    const fromEnv = process.env['OMNI_APP_REPO'];
    if (fromEnv !== undefined && fromEnv !== '') candidates.push(resolve(fromEnv));
    candidates.push(resolve(kernelRoot, '..', 'omniharness-app'));
    candidates.push(resolve(kernelRoot, '..', 'OmniHarness-app'));
    return candidates.find((candidate) => exists(join(candidate, APP_PROBE_RELATIVE)));
  }

  public static rustSiblingHint(kernelRoot: string): string {
    return resolve(kernelRoot, '..', 'omniharness');
  }

  public static consumerSiblingHint(kernelRoot: string): string {
    return resolve(kernelRoot, '..', 'omniharness-app');
  }

  public static cargoRunner(rustRepo: string): CargoOutcome {
    const probe = spawnSync('cargo', ['--version'], { encoding: 'utf8', timeout: 10_000 });
    if (probe.error !== undefined) {
      return 'unavailable';
    }
    // 部分 Windows 工作区执行策略只允许仓内临时目录，缺省保留该兼容路径。
    // 无此限制的宿主可用 CARGO_TARGET_TMPDIR 显式指定外置缓存；
    // 测试命令与断言保持一致，只改变临时文件落点。
    const cargoTmp = resolve(process.env['CARGO_TARGET_TMPDIR'] ?? join(rustRepo, 'target', 'tmp'));
    mkdirSync(cargoTmp, { recursive: true });
    const run = spawnSync('cargo', ['test', '-p', 'omni-core', '--quiet'], {
      cwd: rustRepo,
      env: {
        ...process.env,
        TMP: cargoTmp,
        TEMP: cargoTmp,
        CARGO_TARGET_DIR: process.env['CARGO_TARGET_DIR'] ?? join(tmpdir(), 'omniharness-native-target'),
      },
      encoding: 'utf8',
      timeout: 900_000,
    });
    if (run.error !== undefined) {
      return { status: 1, tail: run.error.message.slice(0, 300) };
    }
    const tail = `${run.stderr ?? ''}${run.stdout ?? ''}`.trim().split('\n').slice(-3).join(' / ');
    return { status: run.status ?? 1, tail: tail.slice(0, 600) };
  }

  public static run(): number {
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

  public static isMain(): boolean {
    if (process.argv[1] === undefined) return false;
    return resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  }
}

if (CrossRepoCheck.isMain()) {
  process.exit(CrossRepoCheck.run());
}
