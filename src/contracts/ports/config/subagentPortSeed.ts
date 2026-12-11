import type { EgressProxyEndpoint } from '../runtime/sandbox/egressProxyEndpoint.ts';
/**
 * 子智能体端口种子（**端口契约**，G25-b/2026-10-03 从 `config/configFactory.ts` 迁入）。
 *
 * 为什么类型要住在 ports：`configBuilder` 与 `configToolRegistry` 需要它来装配工具集，
 * 类型若留在 `configFactory.ts`，这两个文件就得反向 import `configFactory` ⇒ 配置子环
 * （架构门禁 [5] 的第 6 组）。把契约搬进 ports 后，依赖方向重新变成单向：
 * `configFactory → {configBuilder, configToolRegistry, corePortsAssembler}` 与 `corePortsAssembler → configBuilder`。
 */

import type { SubagentPortsShape } from '../subagent/subagentPortsShape.ts';
import type { SubagentOptions } from '../subagent/subagentOptions.ts';
import type { MediaStack } from '../media/mediaStack.ts';
import type { SsrfOptions } from '../security/ssrfOptions.ts';
import type { RuntimeLimitsConfig } from './runtimeLimits/runtimeLimitsConfig.ts';
import type { SubagentTreePort } from '../subagent/subagentTreePort.ts';

/** 子智能体端口种子（缺 tools，待注册表构造完成后回填）。 */
export type SubagentPortSeed = Omit<SubagentPortsShape, 'tools'> & {
  /** 子智能体选项（模型 / 预算 / 工具白名单上限等）。 */
  readonly subagent: SubagentOptions;
  /** 自主目标循环默认最大迭代次数（#S30，供 run_goal 工具读取）。 */
  readonly goalMaxIterations: number;
  /**
   * 运维限制段（`attestkern.json` 的 `limits`，2026-10-30 数据化）。
   *
   * 工具级可配限额（如 `web_fetch` 的缺省超时/字节上限）随种子交给工具装配层：
   * 配置 → 种子 → 工具，避免每个工具各自 import 配置模块（那会形成 config ↔ adapters 环）。
   * 缺省 undefined ⇒ 消费者取 `defaults/limits.json` 的出厂值。
   */
  readonly limits?: RuntimeLimitsConfig | undefined;
  /**
   * 已装配的媒体抽帧栈（M22 迁回，恢复原设计：`resolveTools` 的种子注释「含媒体抽帧栈」）。
   * 恒装配（GIF 路径零外部依赖），`view_image` / `view_media` 据此注册；缺省 undefined ⇒ 工具不注册。
   */
  readonly media?: MediaStack | undefined;
  /**
   * 已解析的 SSRF 选项（M23 断线清偿：组合根 `resolveSsrfPolicy(config.ssrfPolicy)` 后注入，
   * `web_fetch` 出站校验消费；缺省 undefined = 内置默认档，零行为变更）。
   */
  readonly ssrf?: SsrfOptions | undefined;
  /**
   * R2 出口代理端口（可选）：`mode:'proxy'` 档下由组合根启动 `EgressProxy` 后回填——
   * shell / shell_interactive 子进程环境据此注入 `HTTPS_PROXY/HTTP_PROXY`。
   * 缺省/0 = guard 档，行为不变。
   */
  readonly egressProxyPort?: number | (() => number | EgressProxyEndpoint) | undefined;
  /**
   * 父子树（alpha.21）：宿主注入后，编排器把「父 → 子 / 调用 → 子」写入同一实例，
   * 编队面无需等 `tool_result` 即可拿到运行中子会话 id。
   */
  readonly tree?: SubagentTreePort | undefined;
};
