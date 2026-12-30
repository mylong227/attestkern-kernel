
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';
/**
 * 会话存档文件名编解码（2026-10-25，修桌面「创建检查点失败: ENOENT」）。
 *
 * ## 为什么需要
 *
 * `StoragePort` 用**合成 sessionId** 承载检查点数据（`checkpoint:<sid>:<label>`、
 * `checkpoint_index:<sid>`）。`JsonlStorage` 与 `SessionArchiveLayout` 直接把 sessionId 拼进
 * 文件名；Windows 文件名不允许 `:`（它被解释为 NTFS 数据流），`open(...checkpoint:...jsonl.tmp)`
 * 直接 ENOENT/非法。POSIX 能建出带冒号的文件，但同样不可移植。
 *
 * ## 契约
 *
 * - 普通会话 id（`sess_...`、字母数字/`_`/`-`）**逐字节不变**，不破坏既有存档；
 * - 含 Windows 非法字符（`<>:"/\|?*`）或控制字符的 key 用 `encodeURIComponent` 转义；
 * - 编码是幂等的；解码失败时原样返回（不抛错，列表/诊断不因一个坏名中断）。
 */
export class SessionFileCodec {
  /** 事件文件还承载内部账本，不能将其作为对话交给宿主。 */
  public static visible(id: string): boolean {
    return !/^verification_budget:[a-f0-9]{64}$/u.test(id);
  }

  /** Windows 保留字符（encodeURIComponent 会转义其中大部分，这里显式列出便于阅读）。 */
  private static readonly WINDOWS_ILLEGAL = /[<>:"/\\|?*\u0000-\u001f]/u;

  /**
   * 把 sessionId 编码成可落盘的文件名基名。
   *
   * 空串有独立编码（`%00`）：旧实现把 `''` 与字面量 `'_'` 都映射到 `_.jsonl`，
   * 两个会话会静默互相覆盖（2026-11-06 压测复现，ST-1 同批）。文件名长度超过
   * 200 字节时直接抛可行动错误——让文件系统先报 `ENOENT` 只会在重启后才暴露。
   * @param sessionId 原始会话标识（可能是合成 key）。
   * @returns 可安全用于 Windows/POSIX 文件名的基名。
   * @throws sessionId 编码后超过 200 字节（绝大多数文件系统安全边界）。
   */
  public static encode(sessionId: string): string {
    if (sessionId === '') return '%00';
    const encoded = SessionFileCodec.WINDOWS_ILLEGAL.test(sessionId)
      ? encodeURIComponent(sessionId)
      : sessionId;
    if (encoded.length > 200) {
      throw new AttestError(ErrorCode.LIMIT_EXCEEDED, 
        `sessionId 过长：编码后 ${String(encoded.length)} 字节（上限 200）；请使用短 id 或哈希后再落盘`,
      );
    }
    return encoded;
  }

  /**
   * 把文件名基名解码回 sessionId。
   * @param fileBase 文件基名（不含 `.jsonl`）。
   * @returns 原始 sessionId；不是合法编码时原样返回。
   */
  public static decode(fileBase: string): string {
    if (!fileBase.includes('%')) return fileBase;
    try {
      return decodeURIComponent(fileBase);
    } catch {
      return fileBase;
    }
  }
}
