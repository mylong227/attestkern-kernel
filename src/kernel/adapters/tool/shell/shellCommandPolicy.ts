/**
 * shell 工具层命令裁决（A3 工具层纵深第二环）。
 *
 * 位置：本策略运行在**工具内部**，独立于上层 `ToolGate`（审批/沙箱）。二者是纵深关系，
 * 不是替代关系——`ToolGate` 决定「这条命令能不能提权执行」，本策略决定「这条命令的**结构**
 * 是否符合工具自身承诺的安全形状」。
 *
 * 两种模式（默认 `audit`，**零行为变更**）：
 * - `audit`：解析并记录违规（`shell.policy.audit` 日志），不阻断——默认值取 audit 是因为
 *   本工具对外契约包含管道/重定向，把默认改成阻断属行为变更，须由 A2 权限档显式驱动；
 * - `enforce`：命中即拒（fail-closed），错误文案带「策略拒绝」前缀便于上层辨识。
 *
 * 程序名单：显式 options 优先；未给时读 `ATTESTKERN_SHELL_DENY` / `ATTESTKERN_SHELL_ALLOW`
 * （逗号分隔，空白与空项忽略）。`ATTESTKERN_SHELL_POLICY=enforce` + 名单才产生命令层阻断；
 * 只有 audit 时名单只用于审计记录。
 */

import { ENV } from '../../../../contracts/ports/config/envName.ts';
import { adapterEnvironment } from '../../../config/api/adapterEnvironment.ts';
import type { EnvName } from '../../../../contracts/ports/config/envName.ts';
import { log } from '../../../util/api/logging.ts';
import { ShellInterpreter } from '../../../util/api/interpreter.ts';
import type { ShellCommandPlan } from './shellCommandParser.ts';
import { ShellCommandParser } from './shellCommandParser.ts';
import type { ShellPolicyMode } from "./shellCommandPolicy/shellPolicyMode.ts";
export type { ShellCommandPolicyOptions } from "./shellCommandPolicy/shellCommandPolicyOptions.ts";
export type { ShellPolicyMode } from "./shellCommandPolicy/shellPolicyMode.ts";

import type { ShellCommandPolicyOptions } from "./shellCommandPolicy/shellCommandPolicyOptions.ts";

/** 可发起网络外联的常见程序（SEC-02：`--network-allow` 开启时工具层也要拦）。 */
const NETWORK_PROGRAMS: ReadonlySet<string> = new Set([
  'curl',
  'wget',
  'nc',
  'ncat',
  'ssh',
  'scp',
  'rsync',
  'certutil',
  'bitsadmin',
  'invoke-webrequest',
  'iwr',
  'invoke-restmethod',
  // 2026-11-12 审计 P2（M52）：宿主二进制别名（`powershell -c Invoke-RestMethod` 的
  // 程序名是 powershell/pwsh，别名拦截抓不到）+ 同族滥用面。
  'powershell',
  'pwsh',
  'mshta',
  'rundll32',
  'msbuild',
]);

/**
 * shell 命令策略：解析命令结构并按配置裁决，返回拒绝原因或 `undefined`。
 */
export class ShellCommandPolicy {
  /** 裁决模式。 */
  private readonly mode: ShellPolicyMode;
  /** 命令替换是否按违规处理。 */
  private readonly denySubstitution: boolean;
  /** 拒绝程序集合（已归一化）。 */
  private readonly denyPrograms: ReadonlySet<string>;
  /** 程序白名单（已归一化）；`undefined` 表示不启用。 */
  private readonly allowPrograms: ReadonlySet<string> | undefined;
  /** 命令解析器（本策略只依赖其窄接口）。 */
  private readonly parser = new ShellCommandParser();

  /**
   * @param options 策略选项（模式/替换开关/程序名单，全有安全默认）。
   */
  public constructor(options: ShellCommandPolicyOptions = {}) {
    this.mode = options.mode ?? (adapterEnvironment.raw(ENV.shellPolicy) === 'enforce' ? 'enforce' : 'audit');
    this.denySubstitution = options.denySubstitution ?? true;
    const deny = options.denyPrograms ?? ShellCommandPolicy.listFromEnv(ENV.shellDeny);
    const allow = options.allowPrograms ?? ShellCommandPolicy.listFromEnv(ENV.shellAllow);
    this.denyPrograms = new Set((deny ?? []).map((p) => this.normalize(p)));
    this.allowPrograms =
      allow === undefined
        ? undefined
        : new Set(allow.map((p) => this.normalize(p)));
    // 姿态必须可观测：audit + 空 deny 名单 = 命令层当前零阻断，安全水位完全靠上游门禁/OS 沙箱。
    if (this.mode === 'audit' && this.denyPrograms.size === 0) {
      log.warn('shellPolicy.audit_no_denylist', {
        note: 'shell 命令策略当前为 audit 且 deny 名单为空：命令层零阻断（靠 ToolGate 审批 + OS 沙箱兜底）',
      });
    }
  }

  /**
   * 读逗号分隔的程序名单环境变量（去空白、丢空项；全空即未配置）。
   *
   * @param name 登记名（`ENV.shellAllow` / `ENV.shellDeny`）。
   * @returns 名单；未配置或全空时为 undefined。
   */
  private static listFromEnv(name: EnvName): readonly string[] | undefined {
    const raw = adapterEnvironment.raw(name);
    if (raw === undefined) return undefined;
    const values = raw.split(',').map((value) => value.trim()).filter((value) => value !== '');
    return values.length === 0 ? undefined : values;
  }

  /**
   * 裁决一条命令。
   *
   * @param command 已 trim 的命令文本。
   * @returns 拒绝说明（enforce 命中）；否则 `undefined`（含 audit 模式的一切情形）。
   */
  public decide(command: string): string | undefined {
    const outcome = this.parser.parse(command);
    if (!outcome.ok) {
      return this.violation(`命令无法结构化解析：${String(outcome.reason)}`);
    }
    return this.judge(command, outcome.plan);
  }

  /**
   * 按结构化计划逐条判定违规。
   *
   * @param command 原始命令（审计日志用）。
   * @param plan 结构化计划。
   * @returns 拒绝说明或 `undefined`。
   */
  private judge(command: string, plan: ShellCommandPlan): string | undefined {
    if (this.denySubstitution && plan.hasSubstitution) {
      return this.violation(`命令替换（\`$(\` 或反引号）已被工具层策略禁用`);
    }
    const effective = this.effectivePrograms(plan);
    if (typeof effective === 'string') {
      return this.violation(effective);
    }
    for (const name of effective) {
      // SEC-02：一旦配置了网络白名单，shell 子进程的带外通道必须一起收口（不能只包 fetch）。
      if (adapterEnvironment.raw(ENV.networkAllow) !== undefined && NETWORK_PROGRAMS.has(name)) {
        return (
          `命令被工具层策略拒绝：\`${String(name)}\` 属带外网络通道，不在 fetch 守卫覆盖范围内；` +
          `请在白名单内使用受管 fetch，或改用 wget/curl 之外的工具。`
        );
      }
      if (this.denyPrograms.has(name)) {
        return this.violation(`程序 \`${String(name)}\` 在拒绝名单中`);
      }
      if (this.allowPrograms !== undefined && !this.allowPrograms.has(name)) {
        return this.violation(`程序 \`${String(name)}\` 不在白名单中`);
      }
    }
    this.audit(command, plan);
    return undefined;
  }

  /**
   * 展开**实际会执行的程序**（2026-12-12 CR4/R3-U5）。
   *
   * 旧实现只按 `plan.programs`（命令段的第一个词）判定：`cmd /c curl …`、
   * `powershell -Command "Remove-Item …"`、`(del /s /q x)` 的外层程序名是宿主解释器/分组，
   * deny/allow 名单与网络外联名单一个都命中不了——一行包裹即可绕过整层策略。
   *
   * 口径：外层程序名 + 被包裹的内层命令递归展开（括号分组、解释器求值旗标；深度上限
   * {@link ShellInterpreter.MAX_UNWRAP_DEPTH}）。内层命令**无法结构化解析**时返回错误说明
   * 而不是放行（fail-closed：看不清就不同意）。
   *
   * @param plan 结构化计划。
   * @returns 归一化程序名（保序去重）；无法解析内层包裹时为错误说明。
   */
  private effectivePrograms(plan: ShellCommandPlan): readonly string[] | string {
    const names: string[] = [];
    const queue: { readonly segment: string; readonly depth: number }[] = plan.segments.map(
      (segment) => ({ segment, depth: 0 }),
    );
    while (queue.length > 0) {
      const item = queue.shift();
      if (item === undefined) break;
      const tokens = ShellInterpreter.tokensOf(item.segment);
      const program = ShellCommandPolicy.firstProgramToken(tokens);
      const head = program === undefined ? '' : this.normalize(program);
      if (head !== '' && !names.includes(head)) names.push(head);
      if (item.depth >= ShellInterpreter.MAX_UNWRAP_DEPTH) continue;
      const inner = ShellInterpreter.wrapperInnerOf(item.segment);
      if (inner !== undefined) {
        const parsed = this.parser.parse(inner);
        if (!parsed.ok) {
          return `命令包裹层无法结构化解析（${String(parsed.reason)}）`;
        }
        for (const segment of parsed.plan.segments) {
          queue.push({ segment, depth: item.depth + 1 });
        }
      }
      // `find . -exec curl … \;`：-exec 之后是**实际执行的程序**，外层 find 不在 deny 名单。
      for (const execInner of ShellCommandPolicy.findExecInnerOf(item.segment)) {
        const parsed = this.parser.parse(execInner);
        if (!parsed.ok) {
          return `find -exec 内层命令无法结构化解析（${String(parsed.reason)}）`;
        }
        for (const segment of parsed.plan.segments) {
          queue.push({ segment, depth: item.depth + 1 });
        }
      }
    }
    return names;
  }

  /**
   * 取命令段的第一个**程序** token（跳过前置 `NAME=VALUE` 环境赋值）。
   *
   * `FOO=bar curl …` 是合法 shell；只看 `tokens[0]` 会把程序名认成 `FOO=bar`，
   * 整条 deny/allow 判定被一行前缀绕过。
   *
   * @param tokens 命令段 token。
   * @returns 第一个程序 token；全是赋值/空段时为 undefined。
   */
  private static firstProgramToken(tokens: readonly string[]): string | undefined {
    return tokens.find((token) => !/^[A-Za-z_][A-Za-z0-9_]*=\S*$/u.test(token));
  }

  /**
   * 取 `find -exec/-execdir/-ok/-okdir` 之后的内层命令。
   *
   * @param segment 命令段。
   * @returns 内层命令文本列表（无 -exec 时为空）。
   */
  private static findExecInnerOf(segment: string): readonly string[] {
    const tokens = ShellInterpreter.tokensOf(segment);
    const out: string[] = [];
    for (let index = 0; index < tokens.length; index += 1) {
      const token = (tokens[index] as string).toLowerCase();
      if (token !== '-exec' && token !== '-execdir' && token !== '-ok' && token !== '-okdir') continue;
      const inner: string[] = [];
      for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
        const arg = tokens[cursor] as string;
        if (arg === ';' || arg === '\\;' || arg === '+') break;
        inner.push(arg);
      }
      if (inner.length > 0) out.push(inner.join(' '));
    }
    return out;
  }

  /**
   * 违规处理：enforce 返回拒绝说明；audit 只记录日志。
   *
   * @param reason 违规原因（面向模型的中文说明）。
   * @returns enforce 模式下带前缀的拒绝说明；audit 模式下 `undefined`。
   */
  private violation(reason: string): string | undefined {
    if (this.mode === 'enforce') {
      return `命令被工具层策略拒绝：${String(reason)}`;
    }
    log.warn('shell.policy.audit', { reason });
    return undefined;
  }

  /**
   * 审计记录（audit 模式与 enforce 放行路径共用，保证放行命令也有结构化痕迹）。
   *
   * @param command 原始命令。
   * @param plan 结构化计划。
   * @returns 无返回值。
   */
  private audit(command: string, plan: ShellCommandPlan): void {
    if (!plan.hasRedirection && !plan.hasChaining && plan.segments.length === 1) {
      return;
    }
    log.debug('shell.policy.plan', {
      programs: plan.programs,
      segments: plan.segments.length,
      redirection: plan.hasRedirection,
      chaining: plan.hasChaining,
      commandLength: command.length,
    });
  }

  /**
   * 归一化程序名：取路径末段、去 Windows 可执行扩展名、去括号/引号包裹、转小写。
   *
   * 委托 {@link ShellInterpreter.normalizeProgram}——与 turn_diff 的解释器清单同一来源，
   * 避免「策略认 `cmd.exe`、回合分类认 `cmd`」这类静默分叉。
   *
   * @param program 程序名或路径。
   * @returns 归一化名称。
   */
  private normalize(program: string): string {
    return ShellInterpreter.normalizeProgram(program);
  }
}
