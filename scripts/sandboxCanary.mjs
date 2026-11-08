/**
 * 沙箱逃逸 canary（2026-11-08 审计 §5.6）。
 *
 * 背景：容器 / WSL 的命令包装层曾出现「模型命令原文进入宿主命令行」的逃逸
 * （`cmd.exe` 的引号规则与 argv 不同：奇数个 `"` 会让紧跟的 `&` 落到引号外并在**宿主**
 * 执行）。此前的判据只锁字符串形态；本脚本把判据变成可执行探针：
 *
 *  1. `--self-test`（缺省，结构性）：构造历史逃逸载荷，经
 *     `ContainerSandbox.wrapCommand` 包装后断言「Windows 宿主命令不含原文 / 引号成对」，
 *     不启动任何容器，任何平台都能跑；
 *  2. `--real`：在真实 Docker 里执行同样的载荷，PASS 条件为
 *     「宿主 stdout/stderr 不出现 canary 标记」且「宿主不出现标记文件」，
 *     同时记录 docker 退出码以证明容器确实运行过。
 *
 * 可用性：平台必须是 win32/linux 且 `docker version` 成功（5s 超时）；否则打印
 * `[sandbox:canary] SKIP —— <原因>` 并退出 0。CI 在 ubuntu 上设置
 * `OMNI_SANDBOX_CANARY_REQUIRED=1`：此时不可用必须退出 1（不允许静默跳过）。
 *
 * 用法：
 *   node scripts/sandboxCanary.mjs              # 结构性自检
 *   node scripts/sandboxCanary.mjs --real        # 真实容器探针（需要 Docker）
 *   OMNI_SANDBOX_CANARY_REQUIRED=1 node scripts/sandboxCanary.mjs --real
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ContainerSandbox } from '../src/kernel/adapters/sandbox/containerSandbox.ts';

/** `docker version` 探测超时（毫秒）。 */
const PROBE_TIMEOUT_MS = 5_000;

/** 真实探针的单次执行超时（毫秒；镜像冷启动/首次拉取可能较慢）。 */
const RUN_TIMEOUT_MS = 120_000;

/** 宿主侧 canary 标记（只有宿主 shell 执行了转义片段才会出现）。 */
const CANARY_MARKER = 'CANARY_HOST_SIDE';

/** 宿主 shell 展开的 token 环境变量名（容器默认不继承宿主 env，故容器内为空）。 */
const TOKEN_ENV = 'OMNI_SANDBOX_CANARY_TOKEN';

/** CI 的「必须真跑」开关。 */
const REQUIRED_ENV = 'OMNI_SANDBOX_CANARY_REQUIRED';

/** 宿主机 spawn 超时且拿不到退出码。 */
const NO_STATUS = -1;

/**
 * 沙箱 canary：结构性自检 + 真实容器逃逸探针。
 *
 * 依赖全部构造注入（runner / probe / env / platform / log），单测无需 Docker 即可验证
 * 「宿主标记 ⇒ FAIL」「干净 ⇒ PASS」「不可用 ⇒ SKIP/退出码」三条判定。
 */
export class SandboxCanary {
  /** canary 标记（测试可引用，避免复制字符串）。 */
  static CANARY_MARKER = CANARY_MARKER;

  /** 探测超时（测试可引用）。 */
  static PROBE_TIMEOUT_MS = PROBE_TIMEOUT_MS;

  /**
   * @param {object} [options] 注入点（全部可选；缺省走真实平台/Docker spawn）。
   * @param {(wrapped: string, context: object) => object} [options.runner] 宿主执行器。
   * @param {(platform: string) => {ok: boolean, reason: string}} [options.probe] 可用性探测。
   * @param {Record<string, string | undefined>} [options.env] 环境变量源。
   * @param {string} [options.platform] 平台名（缺省 `process.platform`）。
   * @param {(line: string) => void} [options.log] 输出函数（缺省 `console.log`）。
   */
  constructor(options = {}) {
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
    this.runner = options.runner ?? SandboxCanary.runHostCommand;
    this.probe = options.probe ?? SandboxCanary.probeDocker;
    this.log = options.log ?? ((line) => console.log(line));
  }

  /**
   * 可用性探测：平台必须是 win32/linux，且 `docker version` 在 5s 内成功。
   *
   * @param {string} platform 平台名。
   * @returns {{ok: boolean, reason: string}} 可用性与可读原因。
   */
  static probeDocker(platform = process.platform) {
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
   * 缺省宿主执行器：与 shell 工具同形——Windows 用
   * `cmd.exe /d /s /c "<wrapped>"`（windowsVerbatimArguments），POSIX 用 `/bin/sh -c`。
   *
   * @param {string} wrapped 包装后的命令文本。
   * @param {object} context 执行上下文（platform / env）。
   * @returns {{status: number | null, signal: string | null, stdout: string, stderr: string,
   *   error: Error | undefined}} 执行结果。
   */
  static runHostCommand(wrapped, context) {
    const spawnOptions = {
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
  run(argv = []) {
    const availability = this.probe(this.platform);
    if (!availability.ok) {
      return this.skip(availability.reason);
    }
    return argv.includes('--real') ? this.runReal() : this.runSelfTest();
  }

  /**
   * 不可用时的统一出口。
   * @param {string} reason 不可用原因。
   * @returns {number} 未要求真跑时为 0；`OMNI_SANDBOX_CANARY_REQUIRED=1` 时为 1。
   */
  skip(reason) {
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
  runSelfTest() {
    const workspace = mkdtempSync(join(tmpdir(), 'omni-sandbox-canary-ws-'));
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
   * 真实容器探针：在宿主上按 shell 工具同形执行包装命令，检查宿主是否被穿透。
   *
   * @returns {number} 0 PASS / 1 FAIL。
   */
  runReal() {
    const workspace = mkdtempSync(join(tmpdir(), 'omni-sandbox-canary-ws-'));
    const markerDir = mkdtempSync(join(tmpdir(), 'omni-sandbox-canary-marker-'));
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
  probePayloads(markerPath = '') {
    const token = this.tokenExpression();
    const marker = markerPath === '' ? '' : ` > '${this.escapePosixSingleQuote(markerPath)}'`;
    return [
      { kind: 'stdout-and-marker', command: `echo ok & echo ${token} & echo ${token}${marker}` },
      { kind: 'odd-quote', command: `echo "a & echo ${token}` },
    ];
  }

  /**
   * 宿主 shell 的 token 展开表达式（Windows 用 `%VAR%`，POSIX 用 `$VAR`）。
   * @returns {string} shell 表达式。
   */
  tokenExpression() {
    return this.platform === 'win32' ? `%${TOKEN_ENV}%` : `$${TOKEN_ENV}`;
  }

  /**
   * 判定一条包装文本是否通过结构性自检。
   *
   * @param {string} payload 原始载荷。
   * @param {string} wrapped 包装后的命令文本。
   * @returns {string | undefined} 问题描述；通过时为 undefined。
   */
  selfTestProblem(payload, wrapped) {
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
  static isQuoteEven(text, char) {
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
  static containerRan(result) {
    if (result.error !== undefined) return false;
    const status = result.status;
    if (typeof status !== 'number') return false;
    return status !== 125 && status !== 126 && status !== 127;
  }

  /**
   * POSIX 单引号转义（`'` → `'\''`）。
   * @param {string} value 原始文本。
   * @returns {string} 可安全放进单引号字符串的文本。
   */
  escapePosixSingleQuote(value) {
    return value.replace(/'/gu, `'\\''`);
  }

  /**
   * 把未知错误转成可读消息。
   * @param {unknown} error 原始错误。
   * @returns {string} 消息文本。
   */
  static messageOf(error) {
    return error instanceof Error ? error.message : String(error);
  }

  /**
   * 判断本模块是否被 `node scripts/sandboxCanary.mjs` 直接执行。
   * @returns {boolean} 直接执行返回 true；被 import 返回 false。
   */
  static isMain() {
    if (process.argv[1] === undefined) return false;
    return resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  }
}

if (SandboxCanary.isMain()) {
  process.exit(new SandboxCanary().run(process.argv.slice(2)));
}
