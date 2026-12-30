import type { StoragePort } from '../../../contracts/ports/memory/storage/storagePort.ts';
import type { SessionView } from '../../../contracts/ports/runtime/agent/sessionView.ts';
import { WorkbenchHub } from "../workbenchHub.ts";
import type { WorkbenchSessionAuthorizer } from "../workbenchSessionAuthorizer.ts";

/** 服务器选项。 */
export interface WorkbenchServerOptions {
  /** 嵌入式宿主提供活动会话的权威截面，独立工作台合并存档及有界直播缓冲。 */
  readonly sessionView?: (sessionId: string) => Promise<SessionView>;
  /** 会话历史事实源（SSE 回放与 state 投影用）。 */
  readonly storage: StoragePort;
  /** 监听配置（host 必填；port 0 = 内核分配；token 缺省回落 `ATTESTKERN_SERVE_TOKEN`）。 */
  readonly http: { readonly host: string; readonly port: number; readonly token?: string | undefined };
  /** 注入既有 hub（缺省内部新建——要与 `ConfigFactory` 共用时把 `.hub` 同时注入内核配置）。 */
  readonly hub?: WorkbenchHub | undefined;
  /**
   * CORS 允许的 origin（2026-11-04 加固：跨端口浏览器 UI 必需）。
   * `'loopback'`（默认）= 回显回环 origin（localhost/127.0.0.1 任意端口）；
   * 精确字符串 = 只允许该 origin；`'*'` = 全放行（**自担风险**——与令牌鉴权并用时可接受）。
   */
  readonly corsOrigin?: string | undefined;
  /** 历史会话发现钩子（可选）：UI 侧边栏的「过去会话」数据源；缺省只有 hub 所见的活跃会话。 */
  readonly discoverSessions?: (() => Promise<readonly string[]>) | undefined;
  readonly authorizeSession?: WorkbenchSessionAuthorizer | undefined;
}
