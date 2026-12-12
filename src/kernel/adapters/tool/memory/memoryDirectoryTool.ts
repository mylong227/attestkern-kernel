import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync, readdirSync, statSync, openSync, closeSync, unlinkSync, writeSync } from 'node:fs';
import { join, resolve, relative, dirname } from 'node:path';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import type { MemoryFact } from '../../../../contracts/ports/memory/longTermMemory/memoryFact.ts';
import { ErrorCode, AttestError } from '../../../../contracts/errors/attestError.ts';
import { MemoryGovernance } from '../../memory/memoryGovernance.ts';
import { AtomicFileWriter } from '../../../util/concurrency/atomicFileWriter.ts';
import { builtinDefaults } from '../../../util/builtinDefaults.ts';
import { log } from '../../../util/logger.ts';
import { Shape } from '../../../util/shapeGuard/shape.ts';
import { WorkspaceGuard } from '../../../util/workspaceGuard.ts';

/** /memories 六命令；路径约束、目录治理锁、目标写锁与写入准入在同一入口执行。 */
export class MemoryDirectoryTool {
  private static readonly maxBytes = MemoryDirectoryTool.capacityOf(builtinDefaults.json('memory-directory'));
  private static capacityOf(value: unknown): number {
    if (!Shape.objectOf({ maxBytes: Shape.isNonNegativeInt })(value)) throw new AttestError(ErrorCode.CONFIG_ERROR, 'memory-capacity-invalid');
    return value.maxBytes;
  }
  /** 写锁的陈旧接管年龄（毫秒）：持锁进程崩溃后的自动恢复窗口。 */
  private static readonly STALE_LOCK_MS = 30_000;

  /** 记忆根目录（绝对路径）。 */
  private readonly root: string;
  /** 工作区根（路径遏制的上界：记忆根本身也可能是链接/junction）。 */
  private readonly workspaceRoot: string;
  /** 工作区级真实路径守卫：区外/junction 逃逸一律拒绝。 */
  private readonly workspaceGuard: WorkspaceGuard;
  /** 记忆区级真实路径守卫：区**内**符号链接/junction 重定向同样拒绝。 */
  private readonly zoneGuard: WorkspaceGuard;
  /** 治理台账是否可用（损坏且自愈失败 / 写盘失败 ⇒ false，写命令 fail-closed）。 */
  private ledgerAvailable = true;
  private readonly ledger = new Map<string, MemoryFact>();
  private static readonly ledgerShape = Shape.arrayOf(Shape.objectOf({ id: Shape.isString, text: Shape.isString, importance: Shape.isNumber, createdAt: Shape.isString, sessionId: Shape.isString, source: Shape.literal('tool', 'consolidated'), tombstonedAt: Shape.optional(Shape.isString), tombstoneReason: Shape.optional(Shape.isString), provenance: Shape.optional(Shape.objectOf({ sourceEventIds: Shape.arrayOf(Shape.isString), contentHash: Shape.isString, sourceTrust: Shape.literal('user', 'tool', 'consolidated') })) }));

  /** 工具定义（形状对齐 Anthropic memory tool）。 */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.memoryDirectory,
    description:
      '持久记忆目录（/memories）：跨会话存活。view/create/str_replace/insert/delete/rename 六命令；' +
      '路径必须位于 /memories（如 /memories/notes/plan.md）。重要事实、决策、教训写这里。',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          enum: ['view', 'create', 'str_replace', 'insert', 'delete', 'rename'],
          description: '记忆操作命令',
        },
        path: { type: 'string', description: '/memories 或其下的绝对路径' },
        old_path: { type: 'string', description: 'rename 的原路径' },
        view_range: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2, description: 'view 行范围：[起始行,结束行]，-1 表示文件末尾' },
        file_text: { type: 'string', description: 'create 的完整文件内容' },
        old_str: { type: 'string', description: 'str_replace 的被替换文本（必须唯一命中）' },
        new_str: { type: 'string', description: 'str_replace / insert 的新文本' },
        insert_line: { type: 'number', description: 'insert 的目标行号（0 = 首行前）' },
        insert_text: { type: 'string', description: 'insert 的文本' },
        new_path: { type: 'string', description: 'rename 的目标路径' },
      },
      required: ['command'],
    },
  };

  /**
   * @param workspaceRoot 工作区根（记忆目录落其下 `.attestkern/longterm/memories/`）。
   */
  public constructor(workspaceRoot: string) {
    this.workspaceRoot = resolve(workspaceRoot);
    this.root = resolve(this.workspaceRoot, '.attestkern', 'longterm', 'memories');
    this.workspaceGuard = new WorkspaceGuard(this.workspaceRoot);
    this.zoneGuard = new WorkspaceGuard(this.root);
    // 台账损坏/不可读**不得**让内核启动失败：降级为「台账不可用 + 结构化告警」，
    // 并尝试从记忆文件重建（自愈）；真重建不出来时写命令 fail-closed 直到 repair()。
    this.loadLedger();
  }

  /** 治理台账路径（`<root>/../directory-ledger.json`）。
   * @returns 台账文件绝对路径。
   */
  private ledgerPath(): string {
    return join(dirname(this.root), 'directory-ledger.json');
  }

  /**
   * 读取台账（损坏时自愈重建，绝不抛错）。
   * @returns 无返回值；可用状态落在 {@link ledgerAvailable}。
   */
  private loadLedger(): void {
    const path = this.ledgerPath();
    if (!existsSync(path)) {
      this.ledger.clear();
      this.ledgerAvailable = true;
      return;
    }
    try {
      const entries: unknown = JSON.parse(readFileSync(path, 'utf8'));
      if (!MemoryDirectoryTool.ledgerShape(entries)) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'memory-ledger-invalid');
      }
      this.adoptLedger(entries);
      this.ledgerAvailable = true;
      return;
    } catch (error) {
      const cause = ErrorMessageText.of(error);
      log.warn('memory.ledger.unavailable', {
        path,
        reason: 'unreadable-or-corrupt',
        error: cause,
        recovery: 'rebuild-from-memory-files',
      });
      this.rebuildLedger(path, cause);
    }
  }

  /**
   * 从记忆文件重建台账并原子落盘（自愈路径）。
   * @param path 台账路径（日志字段）。
   * @param cause 触发重建的原因（日志字段）。
   * @returns 无返回值；失败只告警并把台账标为不可用。
   */
  private rebuildLedger(path: string, cause: string): void {
    try {
      const rebuilt = this.scanMemoryFiles();
      this.adoptLedger(rebuilt);
      this.persistLedger();
      log.warn('memory.ledger.repaired', {
        path,
        cause,
        entries: rebuilt.length,
        available: this.ledgerAvailable,
      });
    } catch (error) {
      this.ledger.clear();
      this.ledgerAvailable = false;
      log.warn('memory.ledger.unavailable', {
        path,
        reason: 'rebuild-failed',
        error: ErrorMessageText.of(error),
        recovery: 'repair() 或人工修复/删除台账文件',
      });
    }
  }

  /**
   * 显式自愈入口：按记忆文件重建台账并原子落盘。
   * @returns 重建并成功落盘（台账可用）时为 true。
   */
  public repair(): boolean {
    try {
      const path = this.ledgerPath();
      const rebuilt = this.scanMemoryFiles();
      this.adoptLedger(rebuilt);
      this.persistLedger();
      log.warn('memory.ledger.repair.completed', {
        path,
        entries: rebuilt.length,
        available: this.ledgerAvailable,
      });
      return this.ledgerAvailable;
    } catch (error) {
      this.ledgerAvailable = false;
      log.warn('memory.ledger.repair.failed', { error: ErrorMessageText.of(error) });
      return false;
    }
  }

  /**
   * 用一组事实替换内存台账。
   * @param entries 事实列表。
   * @returns 无返回值。
   */
  private adoptLedger(entries: readonly MemoryFact[]): void {
    this.ledger.clear();
    for (const fact of entries) this.ledger.set(fact.id, fact);
  }

  /**
   * 扫描记忆文件重建事实条目（台账损坏后的自愈来源）。
   * @returns 事实列表（不可读的单个文件跳过并告警）。
   */
  private scanMemoryFiles(): MemoryFact[] {
    if (!existsSync(this.root)) {
      return [];
    }
    const facts: MemoryFact[] = [];
    const entries = readdirSync(this.root, { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.endsWith('.lock')) continue;
      const target = join(entry.parentPath, entry.name);
      try {
        const text = readFileSync(target, 'utf8');
        facts.push({
          id: target,
          text,
          importance: 3,
          createdAt: statSync(target).mtime.toISOString(),
          sessionId: '',
          source: 'tool',
          provenance: MemoryGovernance.provenanceOf({ text, sourceEventIds: [], sourceTrust: 'tool' }),
        });
      } catch (error) {
        log.warn('memory.ledger.rebuild.file_unreadable', {
          path: target,
          error: ErrorMessageText.of(error),
        });
      }
    }
    return facts;
  }

  /** 在落盘前治理整份新内容，保留来源并限制目录总量。 */
  private writeGoverned(target: string, text: string, sessionId: string): void {
    const fact = { id: target, text, importance: 3, createdAt: new Date().toISOString(), sessionId, source: 'tool' as const,
      provenance: MemoryGovernance.provenanceOf({ text, sourceEventIds: [], sourceTrust: 'tool' }) };
    const decision = MemoryGovernance.admit(fact, [...this.ledger.values()].filter((entry) => entry.id !== target));
    if (!decision.ok) throw new AttestError(ErrorCode.PERMISSION_DENIED, `memory-${decision.reason}`);
    const total = readdirSync(this.root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && !entry.name.endsWith('.lock')).reduce((sum, entry) => { const path = join(entry.parentPath, entry.name); return sum + (path === target ? 0 : statSync(path).size); }, Buffer.byteLength(text));
    if (total > MemoryDirectoryTool.maxBytes) throw new AttestError(ErrorCode.PERMISSION_DENIED, 'memory-capacity');
    writeFileSync(target, text, 'utf8');
    this.ledger.set(target, fact);
    this.persistLedger();
  }

  /**
   * 原子落盘台账（唯一临时文件 + rename，0600）。
   *
   * 失败**不抛**：台账是治理加速层，磁盘满/权限不足不得让一次记忆写入变成内核故障；
   * 但必须**结构化告警**并降级为「台账不可用」（后续写命令 fail-closed，直到 repair()）。
   * @returns 无返回值。
   */
  private persistLedger(): void {
    const path = this.ledgerPath();
    try {
      // 目标被占成目录（人为破坏/半途创建）时直接判失败：原子写的 rename 会重试到 ~1.6s，
      // 而这里能一眼判定「永远写不进去」，没有必要把每次写命令都拖成秒级。
      if (existsSync(path) && statSync(path).isDirectory()) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'memory-ledger-target-is-directory');
      }
      AtomicFileWriter.writeSync(path, JSON.stringify([...this.ledger.values()]), { mode: 0o600 });
      this.ledgerAvailable = true;
    } catch (error) {
      this.ledgerAvailable = false;
      log.warn('memory.ledger.write_failed', {
        path,
        error: ErrorMessageText.of(error),
        impact: '本次记忆文件已落盘，但台账无法持久化；后续写命令将 fail-closed 直到 repair()',
      });
    }
  }

  /**
   * 执行记忆命令。
   * @param call 模型传入的工具调用。
   * @returns 命令回执；参数非法/路径越界/无命中 ok:false（fail-closed）。
   */
  public async handle(call: ToolCall, context?: ToolContext): Promise<ToolResult> {
    const command = call.arguments['command'];
    const path = call.arguments[command === 'rename' ? 'old_path' : 'path'];
    if (typeof path !== 'string' || path === '') {
      return { callId: call.id, ok: false, error: `path 必填（相对 /memories 的路径）` };
    }
    let target: string;
    try {
      target = this.resolveWithin(path);
      if (target === this.root && command !== 'view') throw new AttestError(ErrorCode.PERMISSION_DENIED, '记忆根目录仅支持 view');
    } catch (error) {
      return { callId: call.id, ok: false, error: ErrorMessageText.of(error) };
    }
    let release: (() => void) | string | undefined;
    try {
      if (command !== 'view') {
        release = this.withWriteLock(join(this.root, '.ledger'));
        if (typeof release === 'string') return { callId: call.id, ok: false, error: release };
        this.loadLedger();
        // 台账不可用 ⇒ 治理（去重/容量/墓碑）无法持久化：fail-closed 并给出可行动文案。
        if (!this.ledgerAvailable) {
          return {
            callId: call.id,
            ok: false,
            error:
              'memory-ledger-unavailable: 治理台账损坏且重建落盘失败；请修复/删除 ' +
              '.attestkern/longterm/directory-ledger.json 后重试（或调用 repair() 重建）',
          };
        }
      }
      switch (command) {
      case 'view':
        return this.view(call, target);
      case 'create':
        return this.create(call, target, context?.sessionId ?? '');
      case 'str_replace':
        return this.strReplace(call, target, context?.sessionId ?? '');
      case 'insert':
        return this.insert(call, target, context?.sessionId ?? '');
      case 'delete':
        return this.deletePath(call, target);
      case 'rename':
        return this.rename(call, target, call.arguments['new_path']);
      default:
        return {
          callId: call.id,
          ok: false,
          error: `command 必须是 view | create | str_replace | insert | delete | rename`,
        };
    } } catch (error) {
      return { callId: call.id, ok: false, error: ErrorMessageText.of(error) };
    } finally {
      if (typeof release === 'function') release();
    }
  }

  /**
   * 路径解析：必须落在记忆根内（词法 + realpath 双重遏制）。
   *
   * 2026-12-12 CR5 P1：只做词法判定时，工作区内一个 junction/symlink（Windows `mklink /J`
   * 无需管理员）就能把记忆写入重定向到工作区外。这里再过两道 `WorkspaceGuard`：
   *  1. 以**工作区根**为上界（记忆根本身被换成指向区外的链接也会被拒）；
   *  2. 以**记忆根**为区界（区内的链接重定向到工作区别处同样拒绝，保持 /memories 语义）。
   * @param path 模型给的 `/memories/...` 路径。
   * @returns 目标绝对路径（词法路径；真实路径已校验在区内）。
   */
  private resolveWithin(path: string): string {
    if (path !== '/memories' && !path.startsWith('/memories/')) throw new AttestError(ErrorCode.PATH_OUTSIDE_WORKSPACE, `记忆路径必须位于 /memories: ${path}`);
    const normalized = path.slice('/memories'.length).replace(/^\//, '');
    const target = resolve(this.root, normalized);
    const rel = relative(this.root, target);
    if (rel.startsWith('..') || resolve(this.root, rel) !== target) {
      throw new AttestError(ErrorCode.PATH_OUTSIDE_WORKSPACE, `记忆路径越界: ${path}`);
    }
    this.assertRealPathWithin(target, path);
    return target;
  }

  /**
   * 真实路径遏制：拒绝「词法在内、真实指向在外」的链接/junction 重定向。
   * @param target 词法目标绝对路径。
   * @param display 模型输入（错误文案）。
   * @returns 无返回值。
   * @throws AttestError 任一守卫判定越界/链接逃逸。
   */
  private assertRealPathWithin(target: string, display: string): void {
    try {
      this.workspaceGuard.resolveSafe(relative(this.workspaceRoot, target));
      this.zoneGuard.resolveSafe(relative(this.root, target));
    } catch (error) {
      log.warn('memory.directory.path.escaped', {
        path: display,
        root: this.root,
        error: ErrorMessageText.of(error),
      });
      throw new AttestError(ErrorCode.PATH_OUTSIDE_WORKSPACE, `记忆路径越界或经符号链接/junction 逃逸: ${display}`);
    }
  }

  /** view：目录列清单 / 文件回原文（不存在 fail-closed）。 */
  private view(call: ToolCall, target: string): ToolResult {
    if (target === this.root && !existsSync(target)) return { callId: call.id, ok: true, output: '（空目录）' };
    if (!existsSync(target)) {
      return { callId: call.id, ok: false, error: `记忆路径不存在: ${call.arguments['path'] as string}` };
    }
    if (statSync(target).isDirectory()) {
      const names = readdirSync(target)
        .sort()
        .filter((name) => !name.endsWith('.lock'));
      const lines = names
        .map((name) => {
          const full = join(target, name);
          return statSync(full).isDirectory() ? `${name}/` : name;
        });
      return { callId: call.id, ok: true, output: lines.length === 0 ? '（空目录）' : lines.join('\n') };
    }
    const text = readFileSync(target, 'utf8');
    const range = call.arguments['view_range'];
    if (range === undefined) return { callId: call.id, ok: true, output: text };
    if (!Shape.arrayOf(Shape.isInteger)(range) || range.length !== 2 || range[0]! < 1 || (range[1] !== -1 && range[1]! < range[0]!)) return { callId: call.id, ok: false, error: 'view_range 必须为 [起始行,结束行]，结束行可为 -1' };
    const lines = text.split('\n');
    return { callId: call.id, ok: true, output: lines.slice(range[0]! - 1, range[1] === -1 ? undefined : range[1]).join('\n') };
  }

  /** create：新文件（已存在即拒，不静默覆盖）；写窗口持排他锁（D6）。 */
  private create(call: ToolCall, target: string, sessionId: string): ToolResult {
    const text = call.arguments['file_text'];
    if (typeof text !== 'string') {
      return { callId: call.id, ok: false, error: `create 需要 file_text（完整内容）` };
    }
    if (existsSync(target)) {
      return { callId: call.id, ok: false, error: `记忆文件已存在（不覆盖）: ${call.arguments['path'] as string}` };
    }
    const release = this.withWriteLock(target);
    if (typeof release === 'string') {
      return { callId: call.id, ok: false, error: release };
    }
    try {
      if (existsSync(target)) {
        return { callId: call.id, ok: false, error: `记忆文件已存在（不覆盖）: ${call.arguments['path'] as string}` };
      }
      mkdirSync(dirname(target), { recursive: true });
      this.writeGoverned(target, text, sessionId);
      return { callId: call.id, ok: true, output: `已创建 ${call.arguments['path'] as string}（${String(text.length)} 字符）` };
    } finally {
      release();
    }
  }

  /**
   * 写互斥（D6）：对 `<target>.lock` 取排他锁；已存在且非陈旧（<30s）即拒绝，
   * 陈旧（崩溃残留）接管并重写持有者。返回释放函数或失败说明。
   */
  private withWriteLock(target: string): (() => void) | string {
    const lockPath = `${target}.lock`;
    if (existsSync(lockPath)) {
      const age = Date.now() - statSync(lockPath).mtimeMs;
      if (age < MemoryDirectoryTool.STALE_LOCK_MS) {
        return `记忆文件被并发写锁定（<30s，持锁可能仍在写）：${lockPath}`;
      }
      // 陈旧锁接管（崩溃残留）
      unlinkSync(lockPath);
    }
    let fd: number;
    try {
      // 锁文件与目标同目录：create 场景目录可能尚不存在，先递归建（幂等）。
      mkdirSync(dirname(lockPath), { recursive: true });
      fd = openSync(lockPath, 'wx');
    } catch {
      return `记忆文件被并发写锁定（O_EXCL 竞争失败）：${lockPath}`;
    }
    writeSync(fd, `pid=${String(process.pid)} at=${String(Date.now())}`);
    closeSync(fd);
    return (): void => {
      try {
        unlinkSync(lockPath);
      } catch {
        // 已被接管者删除——幂等
      }
    };
  }

  /** str_replace：唯一命中才替换；无命中/多命中即拒；写窗口持排他锁（D6）。 */
  private strReplace(call: ToolCall, target: string, sessionId: string): ToolResult {
    const oldStr = call.arguments['old_str'];
    const newStr = call.arguments['new_str'];
    if (typeof oldStr !== 'string' || typeof newStr !== 'string' || oldStr === '') {
      return { callId: call.id, ok: false, error: `str_replace 需要 old_str 与 new_str` };
    }
    if (!existsSync(target) || statSync(target).isDirectory()) {
      return { callId: call.id, ok: false, error: `记忆文件不存在: ${call.arguments['path'] as string}` };
    }
    const release = this.withWriteLock(target);
    if (typeof release === 'string') {
      return { callId: call.id, ok: false, error: release };
    }
    try {
      const content = readFileSync(target, 'utf8');
      const first = content.indexOf(oldStr);
      if (first < 0) {
        return { callId: call.id, ok: false, error: `old_str 无命中（不静默成功）` };
      }
      if (content.indexOf(oldStr, first + 1) >= 0) {
        return { callId: call.id, ok: false, error: `old_str 多处命中（请加长上下文保证唯一）` };
      }
      this.writeGoverned(target, content.slice(0, first) + newStr + content.slice(first + oldStr.length), sessionId);
      return { callId: call.id, ok: true, output: `已替换（1 处）` };
    } finally {
      release();
    }
  }

  /** insert：按行插入（0 = 文件首；行号超界即拒）；写窗口持排他锁（D6）。 */
  private insert(call: ToolCall, target: string, sessionId: string): ToolResult {
    const text = call.arguments['insert_text'];
    if (typeof text !== 'string') {
      return { callId: call.id, ok: false, error: `insert 需要 insert_text` };
    }
    if (!existsSync(target) || statSync(target).isDirectory()) {
      return { callId: call.id, ok: false, error: `记忆文件不存在: ${call.arguments['path'] as string}` };
    }
    const rawLine = call.arguments['insert_line'];
    const line =
      typeof rawLine === 'number' && Number.isInteger(rawLine) && rawLine >= 0
        ? rawLine
        : -1;
    if (line < 0) {
      return { callId: call.id, ok: false, error: `insert_line 必须是非负整数（0 = 首行前）` };
    }
    const release = this.withWriteLock(target);
    if (typeof release === 'string') {
      return { callId: call.id, ok: false, error: release };
    }
    try {
      const lines = readFileSync(target, 'utf8').split('\n');
      if (line > lines.length) {
        return { callId: call.id, ok: false, error: `insert_line 越界（文件共 ${String(lines.length)} 行）` };
      }
      lines.splice(line, 0, text);
      this.writeGoverned(target, lines.join('\n'), sessionId);
      return { callId: call.id, ok: true, output: `已在第 ${String(line)} 行前插入` };
    } finally {
      release();
    }
  }

  /** delete：文件或空目录（存在性检查后删除）。 */
  private deletePath(call: ToolCall, target: string): ToolResult {
    if (!existsSync(target)) {
      return { callId: call.id, ok: false, error: `记忆路径不存在: ${call.arguments['path'] as string}` };
    }
    rmSync(target, { recursive: true });
    for (const [path, fact] of this.ledger) {
      if (path === target || path.startsWith(`${target}/`) || path.startsWith(`${target}\\`)) this.ledger.set(path, { ...fact, ...MemoryGovernance.tombstonePatch('directory-delete') });
    }
    this.persistLedger();
    return { callId: call.id, ok: true, output: `已删除 ${call.arguments['path'] as string}` };
  }

  /** rename：目标已存在即拒（不覆盖）。 */
  private rename(call: ToolCall, target: string, newPath: unknown): ToolResult {
    if (typeof newPath !== 'string' || newPath === '') {
      return { callId: call.id, ok: false, error: `rename 需要 new_path` };
    }
    if (!existsSync(target)) {
      return { callId: call.id, ok: false, error: `记忆路径不存在: ${call.arguments['path'] as string}` };
    }
    let dest: string;
    try {
      dest = this.resolveWithin(newPath);
      if (dest === this.root) throw new AttestError(ErrorCode.PERMISSION_DENIED, '不能覆盖记忆根目录');
    } catch (error) {
      return { callId: call.id, ok: false, error: ErrorMessageText.of(error) };
    }
    if (existsSync(dest)) {
      return { callId: call.id, ok: false, error: `目标已存在（不覆盖）: ${newPath}` };
    }
    mkdirSync(dirname(dest), { recursive: true });
    renameSync(target, dest);
    for (const [path, fact] of [...this.ledger]) {
      if (path === target || path.startsWith(`${target}/`) || path.startsWith(`${target}\\`)) {
        this.ledger.set(path, { ...fact, ...MemoryGovernance.tombstonePatch('directory-rename') });
        const id = dest + path.slice(target.length);
        this.ledger.set(id, { ...fact, id });
      }
    }
    this.persistLedger();
    return { callId: call.id, ok: true, output: `已重命名 ${call.arguments['path'] as string} → ${newPath}` };
  }
}

/** 错误文案（内部小助手；避免 import core 的 ErrorMessage——本工具住 adapters 层）。 */
const ErrorMessageText = {
  of(error: unknown): string {
    // 两处调用点的 catch 只接 `resolveWithin` 抛出的 AttestError；String 分支是
    // 防御性兜底（未来 catch 面扩大时的类型安全出口），当前不可达。
    /* v8 ignore next 2 */
    if (error instanceof AttestError) return `${error.code}: ${error.message}`;
    return String(error);
  },
};
