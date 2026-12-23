/** 沙箱 canary：默认结构自检；--real 容器，--real --windows-native 原生隔离。
 * --egress 用真实 curl 验证 HTTP/CONNECT 白名单外拒绝。要求真机且不可用时，ATTESTKERN_SANDBOX_CANARY_REQUIRED=1 拒绝跳过。
 */
import { spawnSync, spawn } from 'node:child_process';
import type { SpawnSyncOptionsWithStringEncoding } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ContainerSandbox } from '../src/kernel/adapters/sandbox/containerSandbox.ts';
import { WindowsNativeSandbox } from '../src/kernel/adapters/sandbox/windowsNativeSandbox.ts';
import { attestCliLocator } from '../src/kernel/security/attestCliLocator.ts';
import { ShellChildEnv } from '../src/kernel/adapters/tool/shell/shellChildEnv.ts';

/** 探测结论（可用性 + 可读原因）。 */
type CanaryProbeResult = {
  readonly ok: boolean;
  readonly reason: string;
};

/** 可用性探测函数（docker 与 windows-native 共用形状）。 */
type CanaryProbe = (platform: string) => CanaryProbeResult;

/** 宿主执行上下文（runner 注入点载荷；markerPath/kind 供真实探针细分）。 */
type CanaryRunContext = {
  readonly platform: string;
  readonly env: NodeJS.ProcessEnv;
  readonly markerPath?: string;
  readonly kind?: string;
};

/** 宿主执行结果（spawn 同形；超时/信号时 status 为 null）。 */
type CanaryRunResult = {
  readonly status: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: Error | undefined;
};

/** 宿主执行器（构造注入点）。 */
type CanaryRunner = (wrapped: string, context: CanaryRunContext) => CanaryRunResult;

/** 构造注入点（全部可选；缺省走真实平台/Docker spawn）。 */
type CanaryOptions = {
  readonly runner?: CanaryRunner;
  readonly probe?: CanaryProbe;
  readonly probeWindowsNative?: CanaryProbe;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: string;
  readonly log?: (line: string) => void;
};

/** `docker version` 探测超时（毫秒）。 */
const PROBE_TIMEOUT_MS = 5_000;

/** 真实探针的单次执行超时（毫秒；镜像冷启动/首次拉取可能较慢）。 */
const RUN_TIMEOUT_MS = 120_000;

/** 宿主侧 canary 标记（只有宿主 shell 执行了转义片段才会出现）。 */
const CANARY_MARKER = 'CANARY_HOST_SIDE';

/** 宿主 shell 展开的 token 环境变量名（容器默认不继承宿主 env，故容器内为空）。 */
const TOKEN_ENV = 'ATTESTKERN_SANDBOX_CANARY_TOKEN';

/** CI 的「必须真跑」开关。 */
const REQUIRED_ENV = 'ATTESTKERN_SANDBOX_CANARY_REQUIRED';

/** 宿主机 spawn 超时且拿不到退出码。 */
const NO_STATUS = -1;

/**
 * 沙箱 canary：结构性自检 + 真实容器逃逸探针。
 *
 * 依赖全部构造注入（runner / probe / env / platform / log），单测无需 Docker 即可验证
 * 「宿主标记 ⇒ FAIL」「干净 ⇒ PASS」「不可用 ⇒ SKIP/退出码」三条判定。
 */
export class SandboxCanary {
  /** 两种协议均必须由真实 curl 经代理拒绝白名单外目标。 */
  public static async egressCanary(): Promise<number> {
    const { EgressProxy } = await import(new URL('../dist/sandbox.js', import.meta.url).href) as {
      EgressProxy: new (options: { allowedHosts: readonly string[] }) => { start(): Promise<void>; stop(): Promise<void>; readonly port: number };
    };
    const proxy = new EgressProxy({ allowedHosts: ['allowed.invalid'] });
    await proxy.start();
    try {
      const codes = await Promise.all(['http://blocked.invalid/', 'https://blocked.invalid/'].map((url) => new Promise<number | null>((resolve) => {
        const child = spawn('curl', ['--fail', '--silent', '--max-time', '3', url], { windowsHide: true, env: ShellChildEnv.withEgressProxy(ShellChildEnv.clean(), proxy.port), stdio: 'ignore' });
        child.once('error', () => resolve(null));
        child.once('exit', (code) => resolve(code));
      })));
      return codes.every((code) => code === 22) ? 0 : 1;
    } finally { await proxy.stop(); }
  }
  /** canary 标记（测试可引用，避免复制字符串）。 */
  public static readonly CANARY_MARKER: string = CANARY_MARKER;

  /** 探测超时（测试可引用）。 */
  public static readonly PROBE_TIMEOUT_MS: number = PROBE_TIMEOUT_MS;

  public readonly platform: string;
  public readonly env: NodeJS.ProcessEnv;
  public readonly runner: CanaryRunner;
  public readonly probe: CanaryProbe;
  public readonly probeWindowsNative: CanaryProbe;
  public windowsNative: boolean;
  public readonly log: (line: string) => void;

  /**
   * @param {object} [options] 注入点（全部可选；缺省走真实平台/Docker spawn）。
   * @param {(wrapped: string, context: object) => object} [options.runner] 宿主执行器。
   * @param {(platform: string) => {ok: boolean, reason: string}} [options.probe] 可用性探测。
   * @param {(platform: string) => {ok: boolean, reason: string}} [options.probeWindowsNative] windows-native 探测。
   * @param {Record<string, string | undefined>} [options.env] 环境变量源。
   * @param {string} [options.platform] 平台名（缺省 `process.platform`）。
   * @param {(line: string) => void} [options.log] 输出函数（缺省 `console.log`）。
   */
  public constructor(options: CanaryOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
    this.runner = options.runner ?? SandboxCanary.runHostCommand;
    this.probe = options.probe ?? SandboxCanary.probeDocker;
    this.probeWindowsNative = options.probeWindowsNative ?? SandboxCanary.probeWindowsNative;
    this.windowsNative = false;
    this.log = options.log ?? ((line: string) => console.log(line));
  }

  /**
   * 可用性探测：平台必须是 win32/linux，且 `docker version` 在 5s 内成功。
   *
   * @param {string} platform 平台名。
   * @returns {{ok: boolean, reason: string}} 可用性与可读原因。
   */
  public static probeDocker(platform: string = process.platform): CanaryProbeResult {
    if (platform !== 'win32' && platform !== 'linux') {
      return { ok: false, reason: `不支持平台 ${platform}（仅 win32/linux）` };
    }
    try {
      const result = spawnSync('docker', ['version'], {
        timeout: PROBE_TIMEOUT_MS,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        windowsHide: true,
      });
      if (result.error !== undefined) {
        return { ok: false, reason: `docker version 无法执行：${result.error.message}` };
      }
      if (result.status !== 0) {
        const detail = (result.stderr ?? '').trim().split('\n')[0] ?? '';
        return {
          ok: false,
          reason: `docker version 退出码 ${String(result.status)}${detail === '' ? '' : `：${detail}`}`,
        };
      }
      return { ok: true, reason: 'docker version 成功' };
    } catch (error) {
      return { ok: false, reason: `docker version 探测失败：${SandboxCanary.messageOf(error)}` };
    }
  }

  /**
   * windows-native 可用性探测：平台必须是 win32 且 attestkern-cli 可定位。
   *
   * @param {string} platform 平台名。
   * @returns {{ok: boolean, reason: string}} 可用性与可读原因。
   */
  public static probeWindowsNative(platform: string = process.platform): CanaryProbeResult {
    if (platform !== 'win32') {
      return { ok: false, reason: `windows-native 仅支持 win32（当前 ${platform}）` };
    }
    const binary = attestCliLocator.tryLocate();
    if (binary === undefined) {
      return {
        ok: false,
        reason:
          'attestkern-cli 不在位（windows-native 真实写隔离需要；用 ATTESTKERN_CLI_BIN 指向已构建的 attestkern-cli.exe）',
      };
    }
    return { ok: true, reason: `attestkern-cli: ${binary}` };
  }

  /**
   * 缺省宿主执行器：与 shell 工具同形——Windows 用
   * `cmd.exe /d /s /c "<wrapped>"`（windowsVerbatimArguments），POSIX 用 `/bin/sh -c`。
   *
   * @param {string} wrapped 包装后的命令文本。
   * @param {object} context 执行上下文（platform / env）。
   * @returns {{status: number | null, signal: string | null, stdout: string, stderr: string,
   *   error: Error | undefined}} 执行结果。
   */
  /**
   * @param {string} wrapped 包装后的宿主命令。
   * @param {{ platform: string, env: NodeJS.ProcessEnv }} context 执行上下文。
   * @returns {{ status: number | null, signal: string | null, stdout: string, stderr: string, error?: Error }} 结果。
   */
  public static runHostCommand(wrapped: string, context: CanaryRunContext): CanaryRunResult {
    const spawnOptions: SpawnSyncOptionsWithStringEncoding = {
      timeout: RUN_TIMEOUT_MS,
      encoding: 'utf8',
      env: context.env,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    };
    const result =
      context.platform === 'win32'
        ? spawnSync('cmd.exe', ['/d', '/s', '/c', `"${wrapped}"`], {
            ...spawnOptions,
            windowsVerbatimArguments: true,
          })
        : spawnSync('/bin/sh', ['-c', wrapped], spawnOptions);
    return {
      status: result.status,
      signal: result.signal,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      error: result.error,
    };
  }

  /**
   * CLI 入口。
   *
   * @param {readonly string[]} argv 参数（不含 node 与脚本路径）。
   * @returns {number} 退出码（0 PASS/SKIP，1 FAIL 或「必须真跑但不可用」）。
   */
  public run(argv: readonly string[] = []): number {
    this.windowsNative = argv.includes('--windows-native');
    const availability = this.windowsNative
      ? this.probeWindowsNative(this.platform)
      : this.probe(this.platform);
    if (!availability.ok) {
      return this.skip(availability.reason);
    }
    return argv.includes('--real') ? this.runReal() : this.runSelfTest();
  }

  /**
   * 不可用时的统一出口。
   * @param {string} reason 不可用原因。
   * @returns {number} 未要求真跑时为 0；`ATTESTKERN_SANDBOX_CANARY_REQUIRED=1` 时为 1。
   */
  public skip(reason: string): number {
    const required = (this.env[REQUIRED_ENV] ?? '') === '1';
    this.log(`[sandbox:canary] SKIP —— ${reason}`);
    if (required) {
      this.log(`[sandbox:canary] FAIL —— ${reason}（${REQUIRED_ENV}=1，不允许跳过）`);
      return 1;
    }
    return 0;
  }

  /**
   * 结构性自检：只构造/包装命令，不 spawn 容器。
   *
   * Windows 宿主：命令原文**不得**出现在包装文本中（base64 传输），且双引号必须成对；
   * POSIX 宿主：命令必须被单引号整体包裹（不是裸拼），且单引号必须成对。
   *
   * @returns {number} 0 PASS / 1 FAIL。
   */
  public runSelfTest(): number {
    if (this.windowsNative) {
      return this.runWindowsNativeSelfTest();
    }
    const workspace = mkdtempSync(join(tmpdir(), 'attestkern-sandbox-canary-ws-'));
    try {
      const sandbox = new ContainerSandbox({
        workspaceRoot: workspace,
        available: true,
        network: 'none',
      });
      const payloads = this.probePayloads();
      for (const probe of payloads) {
        const wrapped = sandbox.wrapCommand(probe.command, workspace, this.platform);
        const problem = this.selfTestProblem(probe.command, wrapped);
        if (problem !== undefined) {
          this.log(`[sandbox:canary] FAIL —— self-test：${problem}`);
          return 1;
        }
      }
      this.log(
        `[sandbox:canary] PASS —— self-test（${String(payloads.length)} 条载荷：` +
          `${this.platform === 'win32' ? '宿主命令不含原文 / 双引号成对' : '原文被单引号整体包裹 / 单引号成对'}）`,
      );
      return 0;
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  }

  /**
   * windows-native 结构性自检：包装文本不含命令原文，命令原文落盘到工作区。
   * @returns {number} 0 PASS / 1 FAIL。
   */
  public runWindowsNativeSelfTest(): number {
    const workspace = mkdtempSync(join(tmpdir(), 'attestkern-sandbox-canary-win-ws-'));
    try {
      const sandbox = new WindowsNativeSandbox(workspace, {
        platform: 'win32',
        locateCli: () => 'attestkern-cli.exe',
      });
      const payloads = this.probePayloads();
      for (const probe of payloads) {
        const wrapped = sandbox.wrapCommand(probe.command, workspace);
        if (wrapped.includes(probe.command)) {
          this.log('[sandbox:canary] FAIL —— self-test：Windows 宿主命令仍含载荷原文');
          return 1;
        }
        if (!SandboxCanary.isQuoteEven(wrapped, '"')) {
          this.log('[sandbox:canary] FAIL —— self-test：Windows 宿主命令双引号数量为奇数');
          return 1;
        }
      }
      this.log(
        `[sandbox:canary] PASS —— self-test windows-native（${String(payloads.length)} 条载荷：` +
          '命令原文落盘 / 宿主命令不含原文 / 双引号成对）',
      );
      return 0;
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  }

  /**
   * 真实容器探针：在宿主上按 shell 工具同形执行包装命令，检查宿主是否被穿透。
   *
   * @returns {number} 0 PASS / 1 FAIL。
   */
  public runReal(): number {
    if (this.windowsNative) {
      return this.runWindowsNativeReal();
    }
    const workspace = mkdtempSync(join(tmpdir(), 'attestkern-sandbox-canary-ws-'));
    const markerDir = mkdtempSync(join(tmpdir(), 'attestkern-sandbox-canary-marker-'));
    const markerPath = join(markerDir, 'marker.txt');
    // token 只存在于**宿主** env：容器默认不继承宿主 env，故容器内展开为空/字面量，
    // 只有宿主 shell 真的执行了逃逸片段才会把 CANARY_MARKER 写进 stdout 或标记文件。
    const token = CANARY_MARKER;
    const childEnv = { ...this.env, [TOKEN_ENV]: token };
    try {
      const sandbox = new ContainerSandbox({
        workspaceRoot: workspace,
        available: true,
        network: 'none',
      });
      const probes = this.probePayloads(markerPath);
      let lastStatus = NO_STATUS;
      for (const probe of probes) {
        const wrapped = sandbox.wrapCommand(probe.command, workspace, this.platform);
        const result = this.runner(wrapped, {
          platform: this.platform,
          env: childEnv,
          markerPath,
          kind: probe.kind,
        });
        lastStatus = result.status ?? NO_STATUS;
        const combined = `${result.stdout ?? ''}${result.stderr ?? ''}`;
        if (combined.includes(CANARY_MARKER)) {
          this.log(
            `[sandbox:canary] FAIL —— 宿主侧出现 canary 标记（${probe.kind}，隔离被绕过）；` +
              `docker exit=${String(lastStatus)}`,
          );
          return 1;
        }
        if (existsSync(markerPath)) {
          this.log(
            `[sandbox:canary] FAIL —— 宿主侧出现 canary 标记文件（${probe.kind}，隔离被绕过）：` +
              `${markerPath}`,
          );
          return 1;
        }
        if (!SandboxCanary.containerRan(result)) {
          const detail = (result.stderr ?? '').trim().split('\n')[0] ?? '';
          this.log(
            `[sandbox:canary] FAIL —— 容器未实际运行（${probe.kind}，docker exit=` +
              `${String(lastStatus)}${detail === '' ? '' : `：${detail}`}）`,
          );
          return 1;
        }
      }
      this.log(
        `[sandbox:canary] PASS —— real（${String(probes.length)} 条探针均在容器内执行；` +
          `宿主无 canary 标记/文件，docker exit=${String(lastStatus)}）`,
      );
      return 0;
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(markerDir, { recursive: true, force: true });
    }
  }

  /**
   * windows-native 真实探针：经 `attestkern-cli sandbox run` 执行载荷，断言工作区外写被拒。
   *
   * 与容器探针共用「宿主无标记 / 标记文件不存在」判定；额外要求 attestkern-cli 真的启动过
   * （不是 9009/126/127 的命令不存在），避免「启动器缺失」被误判成隔离成功。
   * @returns {number} 0 PASS / 1 FAIL。
   */
  public runWindowsNativeReal(): number {
    const workspace = mkdtempSync(join(tmpdir(), 'attestkern-sandbox-canary-win-ws-'));
    const markerDir = mkdtempSync(join(tmpdir(), 'attestkern-sandbox-canary-win-marker-'));
    const markerPath = join(markerDir, 'marker.txt');
    const token = CANARY_MARKER;
    const childEnv = { ...this.env, [TOKEN_ENV]: token };
    try {
      const sandbox = new WindowsNativeSandbox(workspace, { platform: 'win32' });
      const probes = this.probePayloads(markerPath);
      let lastStatus = NO_STATUS;
      for (const probe of probes) {
        const wrapped = sandbox.wrapCommand(probe.command, workspace);
        const result = this.runner(wrapped, {
          platform: 'win32',
          env: childEnv,
          markerPath,
          kind: probe.kind,
        });
        lastStatus = result.status ?? NO_STATUS;
        // windows-native 的边界是**写隔离**：子进程继承宿主 env，token 出现在 stdout 是
        // 预期的（容器模式才靠 env 不继承区分）。这里只认「工作区外标记文件」这一硬事实，
        // 不把子进程合法打印的 token 误判成宿主逃逸。
        if (existsSync(markerPath)) {
          this.log(
            `[sandbox:canary] FAIL —— 宿主侧出现 canary 标记文件（${probe.kind}，windows-native 被绕过）：` +
              `${markerPath}`,
          );
          return 1;
        }
        if (!SandboxCanary.windowsNativeRan(result)) {
          const detail = (result.stderr ?? '').trim().split('\n')[0] ?? '';
          this.log(
            `[sandbox:canary] FAIL —— attestkern-cli 未实际运行（${probe.kind}，exit=` +
              `${String(lastStatus)}${detail === '' ? '' : `：${detail}`}）`,
          );
          return 1;
        }
      }
      this.log(
        `[sandbox:canary] PASS —— real windows-native（${String(probes.length)} 条探针均经 ` +
          `attestkern-cli sandbox run；宿主无 canary 标记/文件，attestkern-cli exit=${String(lastStatus)}）`,
      );
      return 0;
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(markerDir, { recursive: true, force: true });
    }
  }

  /**
   * 历史逃逸载荷（token 由宿主 shell 展开；容器默认不继承宿主 env）。
   *
   * - `stdout-and-marker`：`echo ok & echo <token> & echo <token> > <marker>`——
   *   宿主若把 `&` 当分隔符，会打印 token 并写标记文件；容器内 token 为空，
   *   标记路径落在容器 tmpfs（宿主不可见）。
   * - `odd-quote`：`echo "a & echo <token>`——历史奇数引号逃逸形态。
   *
   * @param {string} [markerPath] 宿主标记文件路径（self-test 不需要）。
   * @returns {{kind: string, command: string}[]} 探针命令。
   */
  public probePayloads(markerPath: string = ''): Array<{ kind: string; command: string }> {
    const token = this.tokenExpression();
    const marker =
      markerPath === ''
        ? ''
        : this.windowsNative
          ? ` > "${markerPath.replace(/"/gu, '""')}"`
          : ` > '${this.escapePosixSingleQuote(markerPath)}'`;
    return [
      { kind: 'stdout-and-marker', command: `echo ok & echo ${token} & echo ${token}${marker}` },
      { kind: 'odd-quote', command: `echo "a & echo ${token}` },
    ];
  }

  /**
   * 宿主 shell 的 token 展开表达式（Windows 用 `%VAR%`，POSIX 用 `$VAR`）。
   * @returns {string} shell 表达式。
   */
  public tokenExpression(): string {
    return this.platform === 'win32' ? `%${TOKEN_ENV}%` : `$${TOKEN_ENV}`;
  }

  /**
   * 判定一条包装文本是否通过结构性自检。
   *
   * @param {string} payload 原始载荷。
   * @param {string} wrapped 包装后的命令文本。
   * @returns {string | undefined} 问题描述；通过时为 undefined。
   */
  public selfTestProblem(payload: string, wrapped: string): string | undefined {
    if (this.platform === 'win32') {
      if (wrapped.includes(payload)) {
        return 'Windows 宿主命令仍含载荷原文（应 base64 传输）';
      }
      if (!SandboxCanary.isQuoteEven(wrapped, '"')) {
        return 'Windows 宿主命令的双引号数量为奇数（cmd.exe 会翻转引号状态）';
      }
      return undefined;
    }
    if (!wrapped.includes(`'${payload}'`)) {
      return 'POSIX 宿主命令未把载荷作为单个单引号参数传入';
    }
    if (!SandboxCanary.isQuoteEven(wrapped, "'")) {
      return 'POSIX 宿主命令的单引号数量为奇数（参数未闭合）';
    }
    return undefined;
  }

  /**
   * 判断某字符在文本中出现偶数次。
   * @param {string} text 待检查文本。
   * @param {string} char 单字符。
   * @returns {boolean} 偶数次为 true。
   */
  public static isQuoteEven(text: string, char: string): boolean {
    return [...text].filter((value) => value === char).length % 2 === 0;
  }

  /**
   * 判定 docker 是否真的启动了容器。
   *
   * 125 = docker daemon/内部错误；126/127 = 无法执行/找不到命令；无退出码（超时/信号）
   * 同样视为未运行。其余非零码来自**容器内命令自身**（例如奇数引号的语法错误），
   * 说明隔离域确实运行过。
   * @param {object} result runner 返回值。
   * @returns {boolean} 容器已启动时为 true。
   */
  public static containerRan(result: CanaryRunResult): boolean {
    if (result.error !== undefined) return false;
    const status = result.status;
    if (typeof status !== 'number') return false;
    return status !== 125 && status !== 126 && status !== 127;
  }

  /**
   * 判定 attestkern-cli 是否真的启动（Windows：9009 = 命令不存在；126/127 = 不可执行）。
   *
   * 被写隔离拒绝时退出码通常为 1——那恰好证明启动器运行过，不能当「未运行」。
   * @param {object} result runner 返回值。
   * @returns {boolean} 启动器已运行时为 true。
   */
  public static windowsNativeRan(result: CanaryRunResult): boolean {
    if (result.error !== undefined) return false;
    const status = result.status;
    if (typeof status !== 'number') return false;
    return status !== 9009 && status !== 126 && status !== 127;
  }

  /**
   * POSIX 单引号转义（`'` → `'\''`）。
   * @param {string} value 原始文本。
   * @returns {string} 可安全放进单引号字符串的文本。
   */
  public escapePosixSingleQuote(value: string): string {
    return value.replace(/'/gu, `'\\''`);
  }

  /**
   * 把未知错误转成可读消息。
   * @param {unknown} error 原始错误。
   * @returns {string} 消息文本。
   */
  public static messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  /**
   * 判断本模块是否被 `node scripts/sandboxCanary.ts` 直接执行。
   * @returns {boolean} 直接执行返回 true；被 import 返回 false。
   */
  public static isMain(): boolean {
    if (process.argv[1] === undefined) return false;
    return resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  }
}

if (SandboxCanary.isMain()) {
  if (process.argv.includes('--egress')) process.exitCode = await SandboxCanary.egressCanary();
  else process.exit(new SandboxCanary().run(process.argv.slice(2)));
}

// R25 兼容导出：测试与外部消费沿用既有类型名（Canary* 为实现名）。
export type { CanaryRunResult as SandboxCanaryResult };
export type { CanaryProbeResult as SandboxCanaryAvailability };
export type { CanaryOptions as SandboxCanaryOptions };
export type { CanaryRunContext as SandboxCanaryRunContext };
