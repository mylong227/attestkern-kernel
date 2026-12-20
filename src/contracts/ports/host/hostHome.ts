/**
 * 宿主用户归属目录能力端口（阶段3步骤3.4-c3-f）。
 *
 * 协议层需要归属根 / 会话目录 / 临时根来定位令牌文件等用户级状态，但 `AttestHome` 读 env 与 os，
 * 不得让协议层直连实现。本端口由组合根装配，协议层只认此契约。
 */
export interface HostHome {
  /** 用户级归属根绝对路径。 */
  dir(): string;
  /** 用户级会话存档目录绝对路径。 */
  sessionsDir(): string;
  /** 项目临时根绝对路径。 */
  tmpRoot(): string;
}
