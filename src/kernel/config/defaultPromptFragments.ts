import { ShellInvocation } from '../adapters/tool/shell/shellInvocation.ts';
import { HarnessTexts } from '../util/harnessTexts.ts';

/**
 * 默认系统提示片段（组合根资产）：CLI / 服务端共用的常驻指令。
 *
 * 为什么单独成文件（2026-09-19 能力盘点）：提示原先硬编码在 `cliBuildConfig.ts` 的
 * `fragments: [...]` 字面量里，且取向与「编码 Agent」相反——第 1/5 条要求「不要反复调用探索工具」，
 * 第 6d 条更是直接禁止 `npm run build` / `tsc`；而改代码本来就必须连续读文件、跑构建与测试。
 * 结果是：模型在本仓最核心的场景（改代码）里被自己的系统提示按住。
 *
 * 现按场景重写并保留原有全部**真实教训**：
 * - 「重新试试」SOP 原样保留（它修的是一个真实回归：模糊重试指令导致无意义探索、延迟爆炸），
 *   但**作用域收窄**——只约束「用户说了重试但没指明对象」这一种情形，不再波及正常编码流程；
 * - 「禁止重量级命令」同样收窄到该 SOP 内（它源于 Web 工作台环境的内存限制，
 *   不应成为编码任务里跑类型检查的禁令）；
 * - 新增编码闭环三件套：**先看再改、改完自证、按错误再改**，与新增的
 *   `edit` / `grep` / `glob` / `lsp_diagnostics` / `shell.timeout_ms` 能力一一对应。
 *
 * 2026-10-06（第六十一轮真实模型复杂任务跑测）补第四节「运行环境」：
 * 实测在 **Windows** 上用真模型做一件纯编码任务，模型连发 `pwd && ls -la && cat package.json`、
 * 再来 `ls -la src test`、`… | tail -n 12; echo "exit=${PIPESTATUS[0]}"` —— 全部被 cmd.exe 判
 * 「不是内部或外部命令」，**白烧 4 次工具调用与近万 prompt token** 才发现要用 cmd 方言。
 * 根因不是模型笨，而是**系统提示从未告诉它自己在什么平台、shell 是哪一种**：训练语料里的默认假设是
 * POSIX，而本机的 `shell` 工具是 `cmd.exe /d /s /c`（见 {@link ShellInvocation}）。
 * 故把「平台 + shell + 该方言的禁用词」写成常驻约定；shell 路径经 `ShellInvocation.path()`
 * 取**同一事实源**，绝不在这里再写一遍分平台分支。
 */

/**
 * 系统提示里要声明的运行环境。
 *
 * 可注入 ⇒ 「平台方言段」在任意平台上都能被**确定性单测**（不必真跑 Windows 才能断言 Windows 文案）。
 */
export interface PromptEnvironment {
  /** 平台名（`process.platform` 口径：`win32` / `darwin` / `linux` …）。 */
  readonly platform: string;
  /** `shell` 工具实际使用的解释器（Windows 为 `cmd.exe`，POSIX 为 `$SHELL`/`/bin/sh`）。 */
  readonly shell: string;
}

/**
 * 默认系统提示片段（组合根资产）：CLI / 服务端共用的常驻指令。
 *
 * 对外两条入口：{@link DefaultPromptFragments.codingAgent}（主会话用的整段）与
 * {@link DefaultPromptFragments.environmentFragment}（工具集被裁剪的子代只取「运行环境」那一段）。
 * 每一节背后的真实教训见本文件头部注释。
 */
export class DefaultPromptFragments {
  /**
   * 编码 Agent 取向的常驻提示（单片段返回，保持提示结构中「基础片段数」不变）。
   *
   * @param environment 运行环境（平台 + shell）；缺省取当前进程。
   * @returns 基础系统提示片段数组（当前为 1 条）。
   */
  public static codingAgent(
    environment: PromptEnvironment = DefaultPromptFragments.currentEnvironment(),
  ): readonly string[] {
    return [HarnessTexts.codingAgent(environment.platform, environment.shell)];
  }

  /**
   * 当前进程的运行环境（shell 取自 `ShellInvocation`，与真正执行命令的那条路径同源）。
   *
   * @returns 运行环境。
   */
  public static currentEnvironment(): PromptEnvironment {
    return { platform: process.platform, shell: ShellInvocation.path() };
  }

  /**
   * **运行环境片段**（只含第四节）：给工具集被裁剪的子代用。
   *
   * 为什么不给子代整段编码 SOP：子代工具集是裁剪过的（实测暴露 5 个工具 vs 主会话 16 个），
   * 整段 SOP 会指向它没有的 `grep` / `apply_patch` 等工具，反而诱发无效尝试。而「平台 + shell 方言」
   * 是任何工具集都成立的**事实**——实测子代正因为缺这一段，才把 `cmd.exe` 的「不是内部或外部命令」
   * 误判成「隔离环境 shell 不可用」，并把该错误结论回传给主代理。
   *
   * @param environment 运行环境；缺省取当前进程。
   * @returns 单条系统提示片段数组。
   */
  public static environmentFragment(
    environment: PromptEnvironment = DefaultPromptFragments.currentEnvironment(),
  ): readonly string[] {
    return [HarnessTexts.environment(environment.platform, environment.shell).replace(/^\n/, '')];
  }
}
