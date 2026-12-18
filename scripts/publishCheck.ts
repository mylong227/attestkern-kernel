#!/usr/bin/env node
// Checks registry identity, package/native artifacts and the release tag before publication.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 默认 registry（npmrc 未声明时）。 */
const DEFAULT_REGISTRY = 'https://registry.npmjs.org';

/** 最小可注入的 fetch 形状（测试用）。 */
type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string> },
) => Promise<{ status: number; json: () => Promise<unknown> }>;

/** dist-tags 条目（字符串或 `{tag, version}` 对象）。 */
type DistTagEntry = string | { tag?: string; version?: string } | undefined;

/** drift 棘轮执行结果。 */
interface DriftOutcome {
  /** 是否绿。 */
  readonly ok: boolean;
  /** 输出（失败时的可行动原因来源）。 */
  readonly output: string;
}

/** 发布前置条件结论。 */
interface PublishVerdict {
  /** 是否全部就绪。 */
  readonly ok: boolean;
  /** 问题列表。 */
  readonly problems: string[];
  /** 事实快照（`--json` 原样输出）。 */
  readonly facts: {
    /** 包名。 */
    readonly name: string;
    /** 包版本。 */
    readonly version: string;
    /** 声明的发布 tag。 */
    readonly declaredTag: string;
    /** registry 身份（未认证为 null）。 */
    readonly whoami: string | null;
    /** registry 上该版本（未发布为 null）。 */
    readonly published: string | null;
    /** dist-tags 全表（不可达为 null）。 */
    readonly distTags: Record<string, string | { tag?: string; version?: string }> | null;
    /** HEAD 提交（非 git 为 null）。 */
    readonly head: string | null;
    /** tag 指向的提交（缺 tag 为 null）。 */
    readonly tagCommit: string | null;
    /** HEAD 主题（不可读为 null）。 */
    readonly headSubject: string | null;
    /** drift 棘轮结论（跳过为 null）。 */
    readonly driftOk: boolean | null;
    /** package-lock.json 根包版本（无 lockfile 为 null）。 */
    readonly lockVersion: string | null;
  };
}

export class PublishCheck {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('PublishCheck 是纯静态类，禁止实例化');
  }

  /**
   * 评估发布前置条件。
   * @param {string} root 项目根（含 package.json）。
   * @param {object} [options] 注入项（测试用）。
   * @param {{registry: string, token: string | null}} [options.auth] 覆盖凭据读取。
   * @param {FetchLike} [options.fetchImpl] 覆盖 fetch。
   * @param {(args: readonly string[]) => string} [options.git] 覆盖 git 执行（测试注入）。
   * @param {() => {ok: boolean, output: string}} [options.drift] 覆盖 drift 棘轮执行（测试注入）。
   * @returns {Promise<{ok: boolean, problems: string[], facts: {name: string, version: string, declaredTag: string, whoami: string | null, published: string | null, distTags: Record<string, string | {tag?: string, version?: string}> | null, head: string | null, tagCommit: string | null, headSubject: string | null, driftOk: boolean | null, lockVersion: string | null}}>} 结论。
   */
  static async evaluate(
    root: string,
    options: Partial<{ registry: string; auth: { registry: string; token: string | null }; fetchImpl: typeof fetch; git: (args: readonly string[]) => string; drift: () => { ok: boolean; output: string } }> = {},
  ): Promise<PublishVerdict> {
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
    const problems = [];
    const publishConfig = pkg.publishConfig ?? {};
    if (publishConfig.access !== 'public') {
      problems.push('package.json 的 publishConfig.access 必须是 public');
    }
    if (publishConfig.tag !== 'alpha') {
      problems.push('package.json 的 publishConfig.tag 必须是 alpha（防止误发 latest）');
    }
    if (typeof pkg.scripts?.prepack !== 'string' || pkg.scripts.prepack.trim() === '') {
      problems.push('package.json 缺少 prepack（发布包必须先构建并跑 exports 闭包）');
    }
    if (!(Array.isArray(pkg.files) && pkg.files.includes('native')) || !(existsSync(join(root, 'native', `${process.platform}-${process.arch}`, 'attestkern_napi.node')) || existsSync(join(root, 'native', 'attestkern_napi.node')))) problems.push('package.json files 必须含 native 且 对应平台原生模块在位（npm run native:build）');
    // 发布记录守卫：CHANGELOG 必须有本版本段——否则「发了包却查不到改了什么」。
    // 无 CHANGELOG 的测试夹具不强制（只在文件存在时校验）。
    try {
      const changelog = readFileSync(resolve(root, 'CHANGELOG.md'), 'utf8');
      if (!changelog.includes(`## ${String(pkg.version)} — `)) {
        problems.push(`CHANGELOG.md 缺少本版本段（## ${String(pkg.version)} — <日期>）`);
      }
    } catch {
      // 没有 CHANGELOG.md：不阻断（打包/夹具场景）。
    }

    // 原生 crate 版本必须与包版本一致（2026-12-11 CR P1-8）：随包发布的
    // `native/*/attestkern-cli.exe --version` 打印的是 Cargo 版本，曾长期停在 alpha.47
    // 而包已是 alpha.61 —— 装包用户拿到的版本自述与包版本不可信。
    const cargoPath = resolve(root, 'rust', 'Cargo.toml');
    if (existsSync(cargoPath)) {
      const cargo = readFileSync(cargoPath, 'utf8');
      const declared = /\[workspace\.package\][\s\S]*?^\s*version\s*=\s*"([^"]+)"/mu.exec(cargo)?.[1];
      if (declared === undefined) {
        problems.push('rust/Cargo.toml 缺少 [workspace.package] version');
      } else if (declared !== pkg.version) {
        problems.push(
          `rust/Cargo.toml 版本 (${declared}) 与 package.json (${String(pkg.version)}) 不一致：` +
            `随包原生二进制会自述旧版本（RELEASE.md §3 版本收尾必须两处同改）`,
        );
      }
    }

    // 版本单一主源：package-lock.json 根包版本必须与 package.json 一致（CR 3.4 §6.1）。
    // 不一致会让 `npm ci` 装出与包版本自述不同的依赖树——已发布的 tarball 无法按版本复核。
    // 无 lockfile 的夹具/打包场景跳过（不在制品内时无事实可查）。
    let lockVersion: string | null = null;
    const lockPath = resolve(root, 'package-lock.json');
    if (existsSync(lockPath)) {
      try {
        const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as {
          packages?: { ''?: { version?: unknown } };
          version?: unknown;
        };
        const rootVersion = lock.packages?.['']?.version ?? lock.version;
        lockVersion = typeof rootVersion === 'string' ? rootVersion : null;
      } catch {
        // 解析失败在下方统一报问题（lockVersion 保持 null）。
      }
      if (lockVersion !== pkg.version) {
        problems.push(
          `package-lock.json 版本 (${lockVersion ?? '不可读'}) 与 package.json (${String(pkg.version)}) 不一致：` +
            `版本须单一主源，先 npm install --package-lock-only 同步锁文件`,
        );
      }
    }

    // 发布基线：HEAD 必须与 `v<version>` tag 一致（tag 冻结在宿主实际消费的提交）。
    const git = options.git ?? ((args: string[]) => PublishCheck.runGit(root, args));
    const tagName = `v${String(pkg.version)}`;
    let head = null;
    let tagCommit = null;
    try {
      head = git(['rev-parse', 'HEAD']).trim();
      try {
        tagCommit = git(['rev-parse', '--verify', `refs/tags/${tagName}^{commit}`]).trim();
      } catch {
        problems.push(`tag ${tagName} 不存在：发布基线未打 tag（先 git tag -a ${tagName}）`);
      }
      if (tagCommit !== null && head !== tagCommit) {
        problems.push(
          `HEAD (${head.slice(0, 7)}) 与 tag ${tagName} (${tagCommit.slice(0, 7)}) 不一致：` +
            `发布前 git checkout ${tagName}，或先把 tag 对齐到 HEAD`,
        );
      }
    } catch {
      // 非 git 仓库 / 无 git：跳过基线核对（打包/安装后的使用场景）。
      head = null;
      tagCommit = null;
    }

    // R4 判据一（PLAN-2026-11-M E1）：HEAD 必须是版本收尾提交——alpha.48 的教训是
    // fix 提交被直接打 tag，drift 红灯没有任何 release 记账。git 可用时 fail-closed。
    let headSubject = null;
    if (head !== null) {
      try {
        headSubject = git(['log', '-1', '--format=%s']).trim();
      } catch {
        headSubject = null;
      }
      if (headSubject === null || !headSubject.startsWith('chore(release):')) {
        problems.push(
          `HEAD 不是 chore(release) 提交（${headSubject ?? '主题不可读'}）：` +
            `发布收尾必须先走版本收尾提交（RELEASE.md §3：版本号 +1 / CHANGELOG 段 / tag）`,
        );
      }
    }
    // R4 判据二：drift 棘轮必须绿——「带病发布」是 alpha.48 红灯 tag 的直接成因（发布侧兜底；
    // 仅仓内结账场景执行 scripts/convergenceCheck.ts，打包/安装场景跳过）。
    let driftOk = null;
    if (existsSync(join(root, 'scripts', 'convergenceCheck.ts'))) {
      const driftResult = (options.drift ?? (() => PublishCheck.runDrift(root)))();
      driftOk = driftResult.ok;
      if (!driftResult.ok) {
        problems.push(`drift:check 红：预算棘轮不允许带病发布——${PublishCheck.firstProblemOf(driftResult.output)}`);
      }
    }

    const auth = options.auth ?? PublishCheck.readAuth();
    const fetchImpl = options.fetchImpl ?? fetch;
    let whoami = null;
    if (auth.token === null || auth.token === '') {
      problems.push('未找到 npm token：~/.npmrc 无 _authToken（先 npm login 或写入 token）');
    } else {
      try {
        const authWithRegistry = auth as { registry: string; token: string | null };
        const response = await fetchImpl(`${authWithRegistry.registry}/-/whoami`, {
          headers: { authorization: `Bearer ${auth.token}` },
        });
        if (response.status === 200) {
          const body = (await response.json()) as { username?: string };
          whoami = typeof body?.username === 'string' ? body.username : null;
          if (whoami === null) problems.push('registry 认了 token 但未返回用户名');
        } else {
          problems.push(`npm token 被 registry 拒绝（HTTP ${String(response.status)}）：token 失效/撤销或权限不足`);
        }
      } catch (error) {
        problems.push(`registry 不可达：${PublishCheck.messageOf(error)}`);
      }
    }

    let published = null;
    let distTags = null;
    try {
      const encoded = encodeURIComponent(String(pkg.name)).replace('%40', '@');
      const response = await fetchImpl(`${auth.registry}/${encoded}`);
      if (response.status === 200) {
        const body = (await response.json()) as {
          versions?: Record<string, unknown>;
          'dist-tags'?: Record<string, string | { tag?: string; version?: string }>;
        };
        const versions = body?.versions ?? {};
        if (Object.prototype.hasOwnProperty.call(versions, String(pkg.version))) {
          published = String(pkg.version);
        }
        distTags = body?.['dist-tags'] ?? null;
      }
    } catch {
      // 离线只影响「是否已发布」的提示，不改变凭据结论。
    }
    if (published !== null) {
      problems.push(`registry 已存在 ${String(pkg.name)}@${String(pkg.version)}：再发布会冲突`);
    }

    const declaredTag = String(publishConfig.tag ?? 'alpha');
    // 声明的 tag 必须钉在当前 major.minor 线；registry 不可达/首发布时跳过（无事实可查）。
    if (distTags !== null) {
      const taggedVersion = PublishCheck.taggedVersionOf(distTags[declaredTag]);
      if (taggedVersion === null) {
        problems.push(`registry dist-tags 缺少「${declaredTag}」：安装方按 tag 装不到版本（检查发布命令是否带 --tag ${declaredTag}）`);
      } else {
        const versionLine = String(pkg.version).split('.').slice(0, 2).join('.');
        const taggedLine = taggedVersion.replace(/^v/u, '').split('.').slice(0, 2).join('.');
        if (taggedLine !== versionLine) {
          problems.push(
            `dist-tags.${declaredTag}（${taggedVersion}）与包版本 ${String(pkg.version)} 不在同一条 major.minor 线：` +
              `先 npm dist-tag rm ${String(pkg.name)} ${declaredTag} 或把 tag 挪到当前版本线`,
          );
        }
      }
    }

    return {
      ok: problems.length === 0,
      problems,
      facts: {
        name: String(pkg.name),
        version: String(pkg.version),
        declaredTag,
        whoami,
        published,
        distTags,
        head,
        tagCommit,
        headSubject,
        driftOk,
        lockVersion,
      },
    };
  }

  /** 默认 drift 棘轮执行器（`node scripts/convergenceCheck.ts`，退出码 0 为绿）。 */
  static runDrift(root: string): DriftOutcome {
    try {
      const output = execFileSync('node', [join(root, 'scripts', 'convergenceCheck.ts')], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      return { ok: true, output };
    } catch (error) {
      return { ok: false, output: PublishCheck.ioOutputOf(error) };
    }
  }

  /**
   * execFileSync 失败对象的输出提取（`stdout`/`stderr` 可能只给一个；非对象抛出值按 String 兜底）。
   *
   * @param error `catch` 捕获的未知抛出值。
   * @returns 可读输出文本。
   */
  private static ioOutputOf(error: unknown): string {
    if (typeof error !== 'object' || error === null) return String(error);
    const stdout = 'stdout' in error ? error.stdout : undefined;
    const stderr = 'stderr' in error ? error.stderr : undefined;
    if (stdout !== undefined || stderr !== undefined) {
      return `${String(stdout ?? '')}\n${String(stderr ?? '')}`;
    }
    return String(error);
  }

  /** 从 drift 输出提取第一行可行动问题（超预算项或失败摘要，≤200 字符）。 */
  static firstProblemOf(output: string): string {
    const lines = output.split('\n').map((line) => line.trim()).filter((line) => line !== '');
    const hit = lines.find((line) => line.startsWith('「') && line.includes('超预算'))
      ?? lines.find((line) => line.includes('[drift:check]'))
      ?? lines[0];
    return (hit ?? '').slice(0, 200);
  }

  /**
   * 默认 git 执行器（`git -C <root> ...`，stdout 返回；失败抛错）。
   * @param {string} root 项目根。
   * @param {readonly string[]} args git 参数。
   * @returns {string} stdout。
   */
  static runGit(root: string, args: readonly string[]): string {
    return execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  }

  /**
   * 从 npmrc 读取 registry 与 token（`_authToken` 支持 `${ENV}` 间接）。
   * @param {NodeJS.ProcessEnv} [env] 环境（测试注入）。
   * @returns {{registry: string, token: string | null}} 凭据。
   */
  static readAuth(env = process.env) {
    const path = env['NPM_CONFIG_USERCONFIG'] ?? join(homedir(), '.npmrc');
    let text = '';
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      return { registry: DEFAULT_REGISTRY, token: null };
    }
    const registry = /^registry\s*=\s*(\S+)/mu.exec(text)?.[1] ?? DEFAULT_REGISTRY;
    const raw = /_authToken\s*=\s*(\S+)/u.exec(text)?.[1] ?? null;
    let token = raw;
    if (token !== null && token.startsWith('${') && token.endsWith('}')) {
      token = env[token.slice(2, -1)] ?? null;
    }
    return { registry: registry.replace(/\/+$/u, ''), token };
  }

  /**
   * 取 dist-tags 条目的版本串（条目可能是字符串，也可能是 `{tag, version}` 对象）。
   * @param {string | {tag?: string, version?: string} | undefined} entry dist-tags 的单个条目。
   * @returns {string | null} 版本字符串；无法识别时为 null。
   */
  static taggedVersionOf(entry: DistTagEntry): string | null {
    if (typeof entry === 'string') return entry;
    if (typeof entry === 'object' && entry !== null && typeof entry.version === 'string') return entry.version;
    return null;
  }

  /**
   * 从异常里提一行可行动原因。
   * @param {unknown} error 异常。
   * @returns {string} 原因。
   */
  static messageOf(error: unknown): string {
    if (typeof error === 'object' && error !== null && 'message' in error) {
      const message = String(error.message ?? '');
      if (message !== '') return message.split('\n')[0].trim();
    }
    return String(error);
  }

  /** 必须直接加载待发布目录中的文件，不能回退到环境变量指定的开发版。 */
  public static checkNative(root: string): void {
    const dir = resolve(root, 'native', `${process.platform}-${process.arch}`);
    const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const addon = createRequire(import.meta.url)(join(dir, 'attestkern_napi.node'));
    const info = JSON.parse(addon.call(JSON.stringify({ method: 'build.info' })));
    const cli = join(dir, process.platform === 'win32' ? 'attestkern-cli.exe' : 'attestkern-cli');
    const actual = execFileSync(cli, ['--version'], { encoding: 'utf8', timeout: 10000 }).trim();
    if (info.ok !== true || info.version !== version || actual !== `attestkern-cli ${version}`) {
      throw new Error(`native 版本不符：package=${version}, Node-API=${info.version}, CLI=${actual}`);
    }
  }

  /**
   * CLI 入口。
   * @param {readonly string[]} argv 参数（不含 node 与脚本路径）。
   * @returns {Promise<number>} 退出码（0 通过 / 2 未就绪 / 1 其它）。
   */
  public static async main(argv: readonly string[]): Promise<number> {
    const json = argv.includes('--json');
    let result: PublishVerdict;
    try {
      PublishCheck.checkNative(process.cwd());
      result = await PublishCheck.evaluate(process.cwd());
    } catch (error) {
      console.error(`[publish:check] 失败 —— ${PublishCheck.messageOf(error)}`);
      return 1;
    }
    if (json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`package：${result.facts.name}@${result.facts.version}`);
      if (result.facts.lockVersion !== null) {
        console.log(`版本单一主源：package.json ${result.facts.version} / package-lock.json ${result.facts.lockVersion}`);
      }
      console.log(`npm 身份：${result.facts.whoami ?? '（未认证）'}`);
      console.log(`registry 上该版本：${result.facts.published ?? '不存在（首发布）'}`);
      const tags = result.facts.distTags;
      if (tags !== null) {
        console.log(`dist-tags.${result.facts.declaredTag}：${PublishCheck.taggedVersionOf(tags[result.facts.declaredTag]) ?? '缺失'}`);
      }
      if (result.facts.head !== null) {
        const head = String(result.facts.head).slice(0, 7);
        const tag = result.facts.tagCommit === null ? '缺失' : String(result.facts.tagCommit).slice(0, 7);
        console.log(`发布基线：HEAD ${head} / tag v${result.facts.version} ${tag}`);
        console.log(`HEAD 主题：${result.facts.headSubject ?? '（不可读）'}`);
      }
      console.log(
        `drift 棘轮：${result.facts.driftOk === null ? '（跳过：非仓内结账）' : result.facts.driftOk ? '绿' : '红'}`,
      );
      if (result.problems.length > 0) {
        console.error('[publish:check] 未就绪：');
        for (const problem of result.problems) console.error(`  - ${problem}`);
        console.error('  解除后执行：npm run verify && npm publish --tag alpha');
      } else {
        console.log('[publish:check] OK —— 凭据与配置就绪（先 npm run verify，再 npm publish --tag alpha）');
      }
    }
    return result.ok ? 0 : 2;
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

if (PublishCheck.isMain()) {
  process.exitCode = await PublishCheck.main(process.argv.slice(2));
}
