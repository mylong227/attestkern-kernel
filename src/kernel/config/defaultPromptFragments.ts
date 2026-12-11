import { ShellInvocation } from '../adapters/tool/shell/shellInvocation.ts';
import { HarnessTexts } from '../util/harnessTexts/harnessTexts.ts';
import type { PromptEnvironment } from "./defaultPromptFragments/promptEnvironment.ts";
export type { PromptEnvironment } from "./defaultPromptFragments/promptEnvironment.ts";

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
