import { stat } from 'node:fs/promises';
import { ErrorMessage } from '../../../../foundation/errorMessage.ts';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import { WorkspaceGuard } from '../../../util/api/workspace.ts';
import { FileReadLimit } from '../../../util/api/readLimit.ts';
import { TextBom } from '../../../../foundation/textBom.ts';
import { ToolWorkspaceRoot } from '../../../util/api/workspaceFiles.ts';
import { TextDiffSummary } from '../../../../foundation/textDiffSummary.ts';
import { TextThreeWayMerge } from './merge/textThreeWayMerge.ts';
import { TextMergeConflictMessage } from './merge/textMergeConflictMessage.ts';
import { log } from '../../../util/api/logging.ts';
import { FileContentLedger } from './fileContentLedger.ts';
import { PatchApplier } from './patchApplier.ts';
import type { FilePatch } from './patchApplier.ts';
import { WorkspaceFileCoordinator, type FileWriteLease } from './workspaceFileCoordinator.ts';
import { WorkspaceFilePath } from './workspaceFilePath.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';
import { ErrorCode, AttestError } from '../../../../contracts/errors/attestError.ts';

/**
 * 应用补丁工具：unified diff 写入工作区文件。
 *
 * 语义（2026-09-19 重写后 / 2026-10-03 补齐落盘失败面）：
 * - **多文件**：补丁里每个 `+++` 段都会被应用（此前只取首个头，其余被静默丢弃）；
 * - **原子**：先全部解析并全部试算，**任一段失败则一个字节都不写**；落盘阶段任一次写失败，
 *   已写成功的文件会被**回滚**到补丁前内容（新建文件则删除），使「整份补丁」要么全生效、
 *   要么全不生效——旧实现只保证解析期原子，写盘失败会留下**半份补丁**（第 2 个目标写失败时
 *   第 1 个已落盘且无回滚），与类文档承诺矛盾；
 * - **可审计**：覆盖已有文件前与 `write_file` / `edit` 一致地生成 `<file>.bak`；
 * - **并发合并**：有会话基线全文时，先把补丁应用到 base 得到 ours，再与磁盘现状做行级
 *   diff3；双方改不同区域 ⇒ 合并，同区域冲突 ⇒ 整份补丁不落盘（细节见 `mergeWithBaselines`）；
 * - **容错**：行号写偏（±200 行内自动搜）、行尾空白差异、上下文里误带 `read_file` 行号前缀，
 *   都能正确落位（细节见 {@link PatchApplier}）；
 * - `path` 参数仅在**单文件补丁**时用于覆盖头里的目标路径（保持既有用法），多文件补丁以头为准。
 */
export class ApplyPatchTool {
  /** 文本读取前大小闸（实例持有，不通过静态 I/O）。 */
  private readonly readLimit = new FileReadLimit(stat);
  /** 工具定义。 */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.applyPatch,
    description: ToolTexts.description(TOOL_NAMES.applyPatch),
    parameters: {
      type: 'object',
      properties: {
        patch: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.applyPatch, 'patch') },
        path: {
          type: 'string',
          description: ToolTexts.parameter(TOOL_NAMES.applyPatch, 'path'),
        },
      },
      required: ['patch'],
    },
  };

  /** 补丁解析/应用器（纯逻辑，失败不改动原文件）。 */
  private readonly applier = new PatchApplier();

  /**
   * 解析失败时附带的**最小可用格式**。
   *
   * 为什么错误里要带示例：模型常凭记忆写 patch，最常见的两种错法是 ①`*** Begin Patch` 这类
   * 自定义头（本工具只认 unified diff）②`@@` 后不写行号区间。只回「缺少 +++ 头 / 缺少有效
   * hunk」时，模型会**再猜一次**（2026-10-19 鹈鹕会话实测：两次失败后才改用带行号的写法）。
   * 给一段 6 行示例，比任何形容词都省一轮调用。
   */
  private static readonly FORMAT_HINT =
    `需要标准 unified diff（必须带 \`+++\` 文件头与 \`@@ -旧起点,旧行数 +新起点,新行数 @@\`）。示例：\n` +
    '--- a/file.txt\n' +
    '+++ b/file.txt\n' +
    '@@ -1,2 +1,2 @@\n' +
    `-旧的一行\n` +
    `+新的一行\n` +
    ` 未改动的上下文行`;

  /**
   * @param workspaceRoot 工作区根目录（补丁目标必须落在其内，越界即拒绝）。
   * @param ledger 内容账本（S1，可选）：应用前逐目标比对指纹，发现外部改动即整体拒绝。
   */
  public constructor(
    private readonly workspaceRoot: string,
    private readonly ledger?: FileContentLedger,
  ) {}

  /**
   * 应用补丁。
   *
   * @param call 工具调用（实参含 patch，可选 path）。
   * @param context 工具上下文（其 workspaceRoot 优先——子智能体据此落到隔离工作树）。
   * @returns 执行结果：解析失败 / 路径越界 / 任一段应用失败都返回失败且不写任何文件；成功写入全部目标。
   */
  public async handle(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const patch = String(call.arguments['patch'] ?? '');
    const parsed = this.applier.parseFiles(patch);
    if (!parsed.ok) {
      return {
        callId: call.id,
        ok: false,
        error: `${parsed.error}\n${ApplyPatchTool.FORMAT_HINT}`,
      };
    }
    const targets = this.resolveTargets(call, parsed.files);
    if (targets === undefined) {
      return {
        callId: call.id,
        ok: false,
        error: `patch 缺少目标文件（请提供 path 参数或 +++ 头）`,
      };
    }
    // 单文件补丁的 `path` 覆盖：交给应用器结构化替换目标（不再按行前缀改 `+++` 头）。
    const override = parsed.files.length === 1 ? targets[0] : undefined;
    const root = ToolWorkspaceRoot.of(this.workspaceRoot, context);
    // 2026-12-12 CR4/CR5：同一**落盘身份**出现多个 `+++` 段时必须拒绝。`applyMany` 对每段都从
    // **同一份**原文试算，段间不累积；随后逐条 `lease.write` 让后段覆盖前段——前半份改动静默
    // 丢失，回报却是 `ok:true` +「变更 N 个文件」。判重按 `resolve` 后的身份（`./a.ts` 与
    // `a.ts` 是同一条路径；Windows 上大小写也不敏感），不能只比补丁文本。
const identityOf = (target: string): string => {
      // 落盘身份归一与锁键/账本同一实现：Windows 与 macOS 默认卷大小写不敏感。
      return WorkspaceFilePath.keyOf(resolve(root, target));
    };
    const seenIdentities = new Set<string>();
    const duplicated: string[] = [];
    for (const target of targets) {
      const identity = identityOf(target);
      if (seenIdentities.has(identity)) duplicated.push(target);
      seenIdentities.add(identity);
    }
    if (duplicated.length > 0) {
      return {
        callId: call.id,
        ok: false,
        error:
          `同一文件出现多个 +++ 段（${String([...new Set(duplicated)].join(', '))}）：` +
          `请合并为一个段（段内多个 @@ hunk）后重发——分段会让后段覆盖前段，静默丢失改动`,
      };
    }
    const guard = new WorkspaceGuard(root);
    const coordinator = WorkspaceFileCoordinator.of(root);
    const ledger = this.ledger ?? coordinator.ledger;
    const originals = new Map<string, string>();
    const existing = new Set<string>();
    const absolutes: string[] = [];
    for (const target of targets) {
      if (!guard.isInside(target)) {
        return { callId: call.id, ok: false, error: `路径越界: ${String(target)}` };
      }
      const absolute = resolve(root, target);
      try {
        const before = await this.readExisting(absolute, target);
        originals.set(target, before.content);
        absolutes.push(absolute);
        if (before.existed) existing.add(target);
      } catch (error) {
        return { callId: call.id, ok: false, error: ErrorMessage.of(error) };
      }
    }
    try {
      return await coordinator.withWriteMany(
        absolutes,
        (leases) =>
          this.applyWithin(
            call,
            patch,
            targets,
            originals,
            existing,
            leases,
            ledger,
            context.sessionId,
            root,
            override,
          ),
        { ...(context.signal !== undefined ? { signal: context.signal } : {}) },
      );
    } catch (error) {
      return { callId: call.id, ok: false, error: ErrorMessage.of(error) };
    }
  }

  /**
   * 在全部目标锁内：重读现状 → 应用补丁 → 两阶段落盘。
   *
   * @param call 工具调用。
   * @param files 补丁文件段。
   * @param targets 生效目标清单。
   * @param originals 操作开始时的内容。
   * @param existing 操作开始时已存在的目标集合。
   * @param leases 目标绝对路径 → 写租约。
   * @param ledger 账本。
   * @param owner 会话 id。
   * @param root 工作区根。
   * @param override 单文件补丁的目标覆盖（`path` 参数）；多文件时为 undefined。
   * @returns 工具结果。
   */
  private async applyWithin(
    call: ToolCall,
    patch: string,
    targets: readonly string[],
    originals: ReadonlyMap<string, string>,
    existing: ReadonlySet<string>,
    leases: ReadonlyMap<string, FileWriteLease>,
    ledger: FileContentLedger,
    owner: string,
    root: string,
    override: string | undefined,
  ): Promise<ToolResult> {
    const currents = new Map<string, string>();
    for (const target of targets) {
      const lease = leases.get(resolve(root, target));
      currents.set(target, (await lease?.read()) ?? '');
    }
    const merged = targets.some((target) => currents.get(target) !== originals.get(target));
    const threeWay = this.mergeWithBaselines(
      patch,
      targets,
      originals,
      currents,
      ledger,
      owner,
      root,
      override,
    );
    if (threeWay !== undefined) {
      if (!threeWay.ok) return { callId: call.id, ok: false, error: threeWay.error };
      return this.writeAll(
        call.id,
        threeWay.outputs,
        currents,
        originals,
        existing,
        leases,
        ledger,
        owner,
        root,
        merged || threeWay.merged,
      );
    }
    const result = this.applier.applyMany(currents, patch, override);
    if (!result.ok) {
      if (merged) {
        const changed = targets.filter((target) => currents.get(target) !== originals.get(target));
        const detail = changed
          .map(
            (target) =>
              // changed 里的每个 target 都已在 originals / currents 建键；`??` 只为类型收口。
              /* v8 ignore next 1 */
              `${String(target)}：${String(TextDiffSummary.of(originals.get(target) ?? '', currents.get(target) ?? ''))}`,
          )
          .join(`；`);
        return {
          callId: call.id,
          ok: false,
          error:
            `补丁未应用：等待写锁期间目标被其他会话/进程修改（${String(detail)}），且补丁已无法在当前内容上应用。` +
            `为避免改错位置，本次一个字节都未写入；请 read_file 重读后重发补丁。`,
        };
      }
      return { callId: call.id, ok: false, error: `补丁应用失败: ${String(result.error)}` };
    }
    return this.writeAll(
      call.id,
      result.outputs,
      currents,
      originals,
      existing,
      leases,
      ledger,
      owner,
      root,
      merged,
    );
  }

  /**
   * 尝试用会话基线做三方合并：`base + ours(补丁应用到 base) + theirs(磁盘现状)`。
   *
   * @param patch 补丁文本。
   * @param targets 目标清单。
   * @param originals 操作开始时内容。
   * @param currents 拿到锁后的内容。
   * @param ledger 账本。
   * @param owner 会话 id。
   * @param root 工作区根。
   * @param override 单文件补丁的目标覆盖（`path` 参数）；多文件时为 undefined。
   * @returns 合并产出；没有可用基线时 undefined（调用方走「在 current 上重放」的旧路径）。
   */
  private mergeWithBaselines(
    patch: string,
    targets: readonly string[],
    originals: ReadonlyMap<string, string>,
    currents: ReadonlyMap<string, string>,
    ledger: FileContentLedger,
    owner: string,
    root: string,
    override: string | undefined,
  ):
    | {
        readonly ok: true;
        readonly outputs: readonly { readonly targetFile: string; readonly content: string }[];
        readonly merged: boolean;
      }
    | { readonly ok: false; readonly error: string }
    | undefined {
    const baselines = new Map<string, string>();
    for (const target of targets) {
      const absolute = resolve(root, target);
      const text = ledger.baselineTextOf(absolute, owner);
      const hash = ledger.baselineOf(absolute, owner);
      if (text !== undefined && hash !== undefined && FileContentLedger.hashOf(text) === hash) {
        baselines.set(target, text);
      } else if (currents.get(target) !== originals.get(target)) {
        // 该目标在等锁期间变了，却没有基线全文 ⇒ 无法安全合并，退回旧路径（会拒绝）。
        return undefined;
      }
    }
    if (baselines.size === 0) return undefined;
    const baseMap = new Map<string, string>();
    for (const target of targets) {
      const base = baselines.get(target) ?? currents.get(target);
      // currents 对每个 target 都已建键；`??` 只为类型收口。
      /* v8 ignore next 1 */
      baseMap.set(target, base ?? '');
    }
    const baseResult = this.applier.applyMany(baseMap, patch, override);
    if (!baseResult.ok) {
      for (const [target, base] of baselines) {
        if (currents.get(target) === base) continue;
        return {
          ok: false,
          error: FileContentLedger.conflictMessage(
            target,
            `你的基线 ${String(FileContentLedger.shortHash(FileContentLedger.hashOf(base)))}，当前 ${String(
              // currents 对每个 target 都已建键；`??` 只为类型收口。
              /* v8 ignore next 1 */
              FileContentLedger.shortHash(FileContentLedger.hashOf(currents.get(target) ?? '')),
            )}`,
          ),
        };
      }
      return undefined;
    }
    const outputs: { readonly targetFile: string; readonly content: string }[] = [];
    let merged = false;
    for (const output of baseResult.outputs) {
      // outputs 的 targetFile 都来自 targets；`??` 只为类型收口。
      /* v8 ignore next 1 */
      const current = currents.get(output.targetFile) ?? '';
      if (current === output.content) {
        outputs.push(output);
        continue;
      }
      const base = baselines.get(output.targetFile);
      if (base === undefined) return undefined;
      const result = TextThreeWayMerge.merge(base, output.content, current);
      if (!result.ok) {
        if (result.reason === 'too-large') return undefined;
        return {
          ok: false,
          error: TextMergeConflictMessage.format(output.targetFile, `应用补丁`, result.conflicts),
        };
      }
      outputs.push({ targetFile: output.targetFile, content: result.content });
      if (result.content !== output.content) merged = true;
    }
    return { ok: true, outputs, merged };
  }

  /**
   * 解析目标文件清单：`path` 仅在单文件补丁时覆盖（多文件补丁以各自 `+++` 头为准）。
   *
   * @param call 工具调用（实参可能含 path）。
   * @param files 补丁中的文件段。
   * @returns 目标相对路径列表；无法确定时为 undefined。
   */
  private resolveTargets(
    call: ToolCall,
    files: readonly FilePatch[],
  ): readonly string[] | undefined {
    const explicit = call.arguments['path'];
    if (typeof explicit === 'string' && explicit !== '' && files.length === 1) {
      return [explicit];
    }
    const targets = files.map((file) => file.targetFile).filter((target) => target !== '');
    return targets.length > 0 ? targets : undefined;
  }

  /**
   * 原子写入全部产出（两阶段提交 + 失败回滚），并**回报每个目标是否真的变了**。
   *
   * 为什么必须比对前后内容（编码能力，2026-09-26 缺口修复）：旧实现无条件回一句
   * `补丁已应用到 N 个文件`。但 `PatchApplier` 会在 ±200 行内模糊搜位，hunk 只含上下文行时
   * 写入结果与原文件**逐字节相同**——模型却收到「成功」。于是「改了个空操作」被当成「改好了」，
   * 后续自证与结论都建立在假事实上。现在把「变更 / 无变化」如实分开回报。
   *
   * 为什么必须两阶段（2026-10-03 补 PROJECT_BOARD §3-6）：
   *  - **阶段 1（准备）**：为已存在的目标写 `.bak`。此阶段失败时**一个字节都没写**，
   *    直接返回失败即可（与解析期原子一致）。
   *  - **阶段 2（提交）**：逐个落盘；任一次失败即**回滚**已写成功的文件（存在过的还原原文，
   *    新建的删除），并如实报告回滚件数。
   *
   * 并发：本方法只在 `withWriteMany` 持有**全部目标锁**时调用，故准备/提交/回滚不会与其他
   * 会话交错；回滚也走同一租约（原子写），不会留下半截文件。
   *
   * @param callId 工具调用 ID。
   * @param outputs 各目标的新内容。
   * @param currents 各目标拿到写锁后的内容（不存在的目标为空串）。
   * @param originals 各目标操作开始时的内容（用于判断「无变化」）。
   * @param existing 操作开始时已存在的目标集合（决定回滚是还原还是删除）。
   * @param leases 绝对路径 → 写租约。
   * @param ledger 账本。
   * @param owner 会话 id。
   * @param root 工作区根。
   * @param merged 等锁期间是否叠加了其他会话的改动（回报用）。
   * @returns 成功结果（附变更清单）；准备或提交失败时返回失败（提交失败时附回滚情况）。
   */
  private async writeAll(
    callId: string,
    outputs: readonly { readonly targetFile: string; readonly content: string }[],
    currents: ReadonlyMap<string, string>,
    originals: ReadonlyMap<string, string>,
    existing: ReadonlySet<string>,
    leases: ReadonlyMap<string, FileWriteLease>,
    ledger: FileContentLedger,
    owner: string,
    root: string,
    merged: boolean,
  ): Promise<ToolResult> {
    const pending = outputs.filter(
      (output) => (currents.get(output.targetFile) ?? '') !== output.content,
    );
    const unchanged = outputs
      .map((output) => output.targetFile)
      .filter((target) => !pending.some((output) => output.targetFile === target));
    try {
      await this.prepare(pending, existing, leases, root);
    } catch (error) {
      return { callId, ok: false, error: `补丁未落盘（准备阶段失败）: ${String(ErrorMessage.of(error))}` };
    }
    const written: string[] = [];
    for (const output of pending) {
      const lease = leases.get(resolve(root, output.targetFile));
      if (lease === undefined) {
        return { callId, ok: false, error: `补丁目标未持锁: ${String(output.targetFile)}` };
      }
      try {
        await lease.write(output.content);
        written.push(output.targetFile);
      } catch (error) {
        const { rolled, failed } = await this.rollback(
          written,
          originals,
          existing,
          leases,
          ledger,
          owner,
          root,
        );
        return {
          callId,
          ok: false,
          error:
            `补丁落盘失败: ${String(ErrorMessage.of(error))}` +
            // 2026-12-12 CR3：回滚本身也可能失败（磁盘满/权限/占用/租约守卫）。只有**全部**
            // 回滚成功才允许宣称「工作区保持补丁前状态」；否则如实报出仍是补丁后内容的目标。
            (failed.length === 0
              ? `（已回滚 ${String(rolled.length)} 个文件，工作区保持补丁前状态）`
              : `（回滚 ${String(rolled.length)}/${String(written.length)} 个文件；以下目标仍是补丁后内容，需重试或手工还原：` +
                `${String(failed.join(', '))}）`),
        };
      }
    }
    for (const output of pending) {
      ledger.remember(resolve(root, output.targetFile), output.content, owner);
    }
    return {
      callId,
      ok: true,
      output:
        ApplyPatchTool.describe(
          pending.map((output) => output.targetFile),
          unchanged,
        ) + (merged ? `\n［自动合并：目标在等锁期间被其他会话改动，补丁已应用到最新内容］` : ''),
    };
  }

  /**
   * 提交前准备：为**已存在**的目标生成 `.bak`（与 `write_file` / `edit` 同口径）。
   * @param pending 内容确实会变化的目标（顺序即落盘顺序）。
   * @param existing 操作开始时已存在的目标集合。
   * @param leases 绝对路径 → 写租约。
   * @param root 本次调用解析出的工作区根。
   * @returns 准备完成后的 Promise；任一目标准备失败即抛出（调用方据此在**未写任何文件**时返回）。
   */
  private async prepare(
    pending: readonly { readonly targetFile: string; readonly content: string }[],
    existing: ReadonlySet<string>,
    leases: ReadonlyMap<string, FileWriteLease>,
    root: string,
  ): Promise<void> {
    for (const output of pending) {
      if (!existing.has(output.targetFile)) continue;
      const lease = leases.get(resolve(root, output.targetFile));
      // pending 的路径都来自本次 withWriteMany 的 absolutes；守卫只为类型收口。
      /* v8 ignore next 1 */
      if (lease === undefined) throw new AttestError(ErrorCode.CONFLICT, `补丁目标未持锁: ${String(output.targetFile)}`);
      await lease.backup();
    }
  }

  /**
   * 回滚已落盘的目标到补丁前状态（fail-soft：单件回滚失败只告警并计数，不掩盖原始写错误）。
   * @param written 已成功写入的相对路径（按落盘顺序）。
   * @param originals 各目标操作开始时的内容。
   * @param existing 操作开始时已存在的目标集合。
   * @param leases 绝对路径 → 写租约。
   * @param ledger 账本。
   * @param root 本次调用解析出的工作区根。
   * @returns 成功回滚的路径与回滚失败的路径（失败项仍是补丁后内容，调用方须如实报出）。
   */
  private async rollback(
    written: readonly string[],
    originals: ReadonlyMap<string, string>,
    existing: ReadonlySet<string>,
    leases: ReadonlyMap<string, FileWriteLease>,
    ledger: FileContentLedger,
    owner: string,
    root: string,
  ): Promise<{ readonly rolled: readonly string[]; readonly failed: readonly string[] }> {
    const rolled: string[] = [];
    const failed: string[] = [];
    for (const target of [...written].reverse()) {
      const absolute = resolve(root, target);
      const lease = leases.get(absolute);
      try {
        // written 的路径都来自本次 withWriteMany 的 absolutes；守卫只为类型收口。
        if (lease === undefined) throw new AttestError(ErrorCode.CONFLICT, `补丁目标未持锁: ${String(target)}`);
        if (existing.has(target)) {
          // target 来自 originals 建键的 pending；?? 只为类型收口。
          /* v8 ignore next 1 */
          await lease.write(originals.get(target) ?? '');
        } else {
          await lease.remove();
        }
        // 回滚后磁盘回到补丁前：账本必须跟着退回，否则下一次写入会拿「补丁后版本」误判。
        if (existing.has(target)) {
          /* v8 ignore next 1 */
          ledger.remember(absolute, originals.get(target) ?? '', owner);
        } else {
          ledger.forget(absolute);
        }
        rolled.push(target);
      } catch (error) {
        failed.push(target);
        log.warn('tool.apply_patch.rollback.failed', {
          target,
          error: ErrorMessage.of(error),
        });
      }
    }
    return { rolled, failed };
  }

  /**
   * 组装变更回报文本（零变化时给出显式提示，避免模型把空操作读成成功修改）。
   *
   * @param changed 内容确实发生变化的相对路径。
   * @param unchanged 内容与原文件逐字节相同的相对路径。
   * @returns 面向模型的可读回报。
   */
  private static describe(changed: readonly string[], unchanged: readonly string[]): string {
    if (changed.length === 0) {
      return (
        `补丁已解析，但**未改变任何文件**（${String(unchanged.join(', '))}）：hunk 可能只含上下文行，` +
        `或改动已存在。请核对补丁内容后重发。`
      );
    }
    const head = `补丁已应用，变更 ${String(changed.length)} 个文件: ${String(changed.join(', '))}`;
    return unchanged.length === 0
      ? head
      : `${String(head)}；另有 ${String(unchanged.length)} 个文件无变化（${String(unchanged.join(', '))}）`;
  }

  /**
   * 读取已有文件。
   *
   * `existed` 必须与内容分开返回：空文件与不存在的文件读回的都是空串，而回滚时二者处置相反
   * （写回空串 vs 删除）。**只把 ENOENT 视为「不存在」**——EACCES / EISDIR 等真错误必须上抛，
   * 否则「读不到」会被伪装成「新建文件」，接着把目标当新文件覆盖写掉。
   * @param file 目标文件绝对路径。
   * @param target 目标相对路径（错误标注用）。
   * @returns 文件内容与是否存在标记。
   * @throws 非 ENOENT 的读取错误（fail-closed，绝不当作「不存在」）。
   */
  private async readExisting(
    file: string,
    target: string,
  ): Promise<{ readonly content: string; readonly existed: boolean }> {
    try {
      await this.readLimit.assertWithin(file);
      return { content: TextBom.strip(await readFile(file, 'utf8')), existed: true };
    } catch (error) {
      if (ApplyPatchTool.isMissing(error)) {
        return { content: '', existed: false };
      }
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `读取 ${String(target)} 失败: ${String(ErrorMessage.of(error))}`);
    }
  }

  /** 判断读取错误是否为「文件不存在」。
   * @param error 抛出的任意值。
   * @returns 错误码为 ENOENT 时为 true。
   */
  private static isMissing(error: unknown): boolean {
    return (
      typeof error === 'object' && error !== null && (error as { code?: string }).code === 'ENOENT'
    );
  }
}
