import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import type { AcpAuthentication } from './acpAuthentication.ts';
import type { AcpSessionUpdate } from './acpProtocol.ts';
import { ACP_ERROR_INVALID_PARAMS } from './acpProtocol.ts';
import { AcpRequestError } from './acpRequestError.ts';
import type { AcpSessionLifecycleOptions } from "./acpSessionLifecycle/acpSessionLifecycleOptions.ts";
import type { AcpSessionRegistry, AcpSessionState } from './acpSessionRegistry.ts';
import { AcpValidation } from './acpValidation.ts';
export type { AcpSessionLifecycleOptions } from "./acpSessionLifecycle/acpSessionLifecycleOptions.ts";

/**
 * ACP 会话生命周期方法集：`session/new|load|list|resume|close`。
 *
 * 从 `AcpServer` 拆出的原因有两条：服务端方法数/行数接近上帝类阈值；这五个方法共享
 * 同一组状态（registry / 认证门禁 / 打开会话 / 权限收尾），集中后才不会出现
 * 「resume 忘了查 closed」「close 忘了收权限」这类跨方法不一致。
 */
export class AcpSessionLifecycle {
  /** 活跃会话表。 */
  private readonly registry: AcpSessionRegistry;
  /** 认证状态。 */
  private readonly auth: AcpAuthentication;
  /** 打开会话的回调。 */
  private readonly openSession: (sessionId: string, cwd: string) => Promise<AcpSessionState>;
  /** 推送 session/update 的回调。 */
  private readonly sendUpdate: (sessionId: string, update: AcpSessionUpdate) => void;
  /** 权限收尾回调。 */
  private readonly settlePermissions: (permissionIds: readonly number[]) => void;
  /** 打开中的会话（并发 resume/load 同一 id 时复用同一 Promise，避免覆盖注册表）。 */
  private readonly opening = new Map<string, Promise<AcpSessionState>>();
  /** 带前缀的 ID 生成（由构造注入）。 */
  private readonly nextId: (prefix?: string) => string;

  /**
   * @param options 会话表、认证状态与三个协作者回调。
   */
  public constructor(options: AcpSessionLifecycleOptions) {
    this.registry = options.registry;
    this.auth = options.auth;
    this.openSession = options.openSession;
    this.sendUpdate = options.sendUpdate;
    this.settlePermissions = options.settlePermissions;
    this.nextId = options.nextId;
  }

  /**
   * session/new：按 Client 给出的 cwd 创建独立会话。
   * @param params 请求参数（cwd 必须是绝对路径）。
   * @returns `{ sessionId }`。
   */
  public async newSession(params: unknown): Promise<unknown> {
    this.auth.require();
    const record = AcpValidation.recordOf(params);
    const cwd = AcpValidation.requireAbsoluteCwd(record);
    const sessionId = this.nextId('sess');
    const state = await this.openSession(sessionId, cwd);
    this.registry.touch(state);
    return { sessionId: state.id };
  }

  /**
   * session/load：创建（或复用）会话运行时并回放历史事件。
   *
   * 被 `session/close` 关闭过的 id 允许重新加载（close 只释放活跃资源，不删除会话）；
   * 新建运行时后加载失败时 fail-closed（关闭并上抛）。
   * @param params 请求参数（sessionId / cwd）。
   * @returns 空对象。
   */
  public async loadSession(params: unknown): Promise<unknown> {
    this.auth.require();
    const record = AcpValidation.recordOf(params);
    const sessionId = AcpValidation.requireString(record, 'sessionId');
    const cwd = AcpValidation.requireAbsoluteCwd(record);
    const existing = this.registry.get(sessionId);
    if (existing !== undefined && existing.cwd !== cwd) {
      throw new AcpRequestError(
        `会话 ${String(sessionId)} 的 cwd 不匹配: ${String(cwd)}`,
        ACP_ERROR_INVALID_PARAMS,
      );
    }
    const state = existing ?? (await this.openOnce(sessionId, cwd));
    try {
      const events = await state.runtime.load();
      this.registry.forgetClosed(sessionId);
      this.replay(state, events);
      this.registry.touch(state);
      return {};
    } catch (error) {
      if (existing === undefined) this.registry.close(sessionId, this.settlePermissions);
      throw error;
    }
  }

  /**
   * session/list：列出本连接内的活跃会话（只读；可选 cwd 过滤）。
   * @param params 请求参数（cwd 可选，必须是绝对路径）。
   * @returns `{ sessions }`（最近活动时间倒序）。
   */
  public listSessions(params: unknown): unknown {
    this.auth.require();
    const record = AcpValidation.recordOf(params);
    const cwd = AcpValidation.optionalAbsoluteCwd(record);
    const all = this.registry.list(cwd);
    // 2026-10-29：cursor 分页（ACP 规范允许 cursor；此前接受却忽略，客户端无法翻页）。
    // 游标语义 = 上一页最后一条 sessionId；未知游标 fail-closed，不静默回第一页（会让客户端死循环）。
    const cursor = typeof record['cursor'] === 'string' ? record['cursor'] : undefined;
    let start = 0;
    if (cursor !== undefined && cursor !== '') {
      const index = all.findIndex((session) => session.sessionId === cursor);
      if (index < 0) {
        throw new AcpRequestError(
          `session/list cursor 不存在: ${String(cursor)}`,
          ACP_ERROR_INVALID_PARAMS,
        );
      }
      start = index + 1;
    }
    const pageSize = 50;
    const page = all.slice(start, start + pageSize);
    const last = page[page.length - 1];
    const nextCursor =
      start + pageSize < all.length && last !== undefined ? last.sessionId : undefined;
    return {
      sessions: page,
      ...(nextCursor !== undefined ? { nextCursor } : {}),
    };
  }

  /**
   * session/resume：复用既有会话继续 prompt（不回放历史）。
   *
   * 活跃会话直接返回；持久化但未激活的会话先恢复运行时并读一次历史（空历史 = 不存在，
   * fail-closed）。被显式 close 的 id 直接拒绝，避免「关闭后又被静默复活」。
   * @param params 请求参数（sessionId / cwd）。
   * @returns 空对象。
   */
  public async resumeSession(params: unknown): Promise<unknown> {
    this.auth.require();
    const record = AcpValidation.recordOf(params);
    const sessionId = AcpValidation.requireString(record, 'sessionId');
    const cwd = AcpValidation.requireAbsoluteCwd(record);
    if (this.registry.wasClosed(sessionId)) {
      throw new AcpRequestError(`会话已关闭: ${String(sessionId)}`, ACP_ERROR_INVALID_PARAMS);
    }
    const existing = this.registry.get(sessionId);
    if (existing !== undefined) {
      if (existing.cwd !== cwd) {
        throw new AcpRequestError(
          `会话 ${String(sessionId)} 的 cwd 不匹配: ${String(cwd)}`,
          ACP_ERROR_INVALID_PARAMS,
        );
      }
      this.registry.touch(existing);
      return {};
    }
    const state = await this.openOnce(sessionId, cwd);
    let events: readonly SessionEvent[];
    try {
      events = await state.runtime.load();
    } catch (error) {
      this.registry.close(sessionId, this.settlePermissions);
      throw error;
    }
    if (this.registry.wasClosed(sessionId)) {
      // 并发的 session/close 在 load 期间生效：不得把已关闭的会话当作恢复成功。
      this.registry.close(sessionId, this.settlePermissions);
      throw new AcpRequestError(`会话已关闭: ${String(sessionId)}`, ACP_ERROR_INVALID_PARAMS);
    }
    if (events.length === 0) {
      this.registry.close(sessionId, this.settlePermissions);
      throw new AcpRequestError(`未知会话: ${String(sessionId)}`, ACP_ERROR_INVALID_PARAMS);
    }
    this.registry.touch(state);
    return {};
  }

  /**
   * session/close：取消在跑回合、释放 mapper/运行时、移除会话；重复 close 幂等。
   * @param params 请求参数（sessionId）。
   * @returns 空对象。
   */
  public closeSession(params: unknown): unknown {
    // 2026-11-12 审计 P1（M50）：破坏性操作不得比读操作更宽松——logout 只清身份不清
    // 会话，未认证连接此后仍可关闭全部会话（分层倒置）。补齐 requireAuth。
    this.auth.require();
    const record = AcpValidation.recordOf(params);
    const sessionId = AcpValidation.requireString(record, 'sessionId');
    const state = this.registry.close(sessionId, this.settlePermissions);
    if (state !== undefined) return {};
    if (this.registry.wasClosed(sessionId)) return {};
    throw new AcpRequestError(`未知会话: ${String(sessionId)}`, ACP_ERROR_INVALID_PARAMS);
  }

  /**
   * 单飞打开会话：注册表已有则直接复用；同一 id 的并发打开共享同一个 Promise。
   *
   * 2026-12-12 CR2 M2：旧实现是 `get()` → `await openSession()` 的 check-then-act，
   * 两条并发 resume/load 会对同一 id 各建一个 runtime，后写覆盖先写，先建的那份
   * 永远不会被 dispose（挂在状态表外）。
   * @param sessionId 会话 id。
   * @param cwd 会话 cwd。
   * @returns 会话状态。
   */
  private async openOnce(sessionId: string, cwd: string): Promise<AcpSessionState> {
    const existing = this.registry.get(sessionId);
    if (existing !== undefined) return existing;
    const inFlight = this.opening.get(sessionId);
    if (inFlight !== undefined) return inFlight;
    const pending = this.openSession(sessionId, cwd);
    this.opening.set(sessionId, pending);
    try {
      return await pending;
    } finally {
      this.opening.delete(sessionId);
    }
  }

  /**
   * 回放历史事件（session/load 专用）；回放标志让 user 消息也作为 `user_message_chunk` 发出。
   * @param state 会话状态。
   * @param events 历史事件。
   * @returns 无返回值。
   */
  private replay(state: AcpSessionState, events: readonly SessionEvent[]): void {
    for (const event of events) {
      for (const update of state.mapper.map(event, { replay: true })) {
        this.sendUpdate(state.id, update);
      }
    }
  }
}
