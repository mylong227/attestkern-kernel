/**
 * 结论引用检查（R10/A2，2026-11-15）。
 *
 * 解决的问题：「假完成」——本回合确实把文件写进了工作区，收尾文本却没有任何可复核的引用
 * （文件路径 / `file:line` / 结果 id / URL），上层只能把一句「done」读成「做完了」。
 *
 * 本类只回答一个**机械**问题：结论里有没有可定位的引用。不做语义判断（不猜结论对不对、
 * 不判改动是否满足需求），也不替代完成闸门与证据账本——它补的是「引用」这一维：
 *
 *  1. 触发面只认**文件写类工具**（`FILE_WRITE_TOOL_NAMES`：`write_file` / `edit` /
 *     `apply_patch`，与 `MutationTargets.WRITE_TOOLS` 同源）。`shell` / `run_code` /
 *     `shell_job` / `remember` 这类「成功但未必产出工作区文件」的工具**不触发**检查：
 *     它们属于写类**安全**口径（`MUTATING_TOOL_NAMES`），拿它当触发面会把「跑一条命令
 *     后只答结论」的问答误判成假完成；
 *  2. 纯问答 / 只读工具成功 / 空文本 ⇒ 通过：引用不是问答的义务；空文本交给既有逻辑
 *     （兜底总结、空响应重试）处理，不重复惩罚；
 *  3. 文件写类成功但全文零引用 ⇒ `ok: false`（调用方据此把完成状态记 `unverified`，
 *     **不阻断收尾**——引用缺失是质量信号，不是安全边界）；
 *  4. 引用形态只认**可机械定位**的几类（见 `CITATION_PATTERNS`）；「结果 id」
 *     （`spill_xxx` / `job_xxx` / 8 位以上十六进制）必须在**成功工具输出里真实出现过**
 *     才算引用，防模型编一个 id 充数。
 *
 * 集合口径：文件名单位于 contracts（`TOOL_NAMES` / `FILE_WRITE_TOOL_NAMES`），本类只取
 * string 视图，不另立名单。
 */
import { FILE_WRITE_TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 一条成功工具结果的证据视图（工具名 + 输出）。 */
export interface CitationSuccess {
  /** 工具名（`TOOL_NAMES` 的值；触发面判据见 `FILE_WRITE_TOOL_NAMES`）。 */
  readonly toolName: string;
  /** 工具结果输出（可选）：用于核对模型引用的结果 id 是否真实出现过。 */
  readonly output?: string | undefined;
}

/** 引用检查输入。 */
export interface CitationInput {
  /** 收尾文本：模型对外结论（`undefined` / 空白表示本回合未产文本）。 */
  readonly finalText: string | undefined;
  /** 本回合成功的工具结果（调用方按 `ok === true` 且能配对到具名调用筛出）。 */
  readonly successes: readonly CitationSuccess[];
  /**
   * 本回合工作区是否发生了可精确记账的变更（`TurnDiffTracker.changedCount > 0`）。
   *
   * 补的是「经 `shell` 落盘（`sed -i` / `git apply`）」这条路径：文件写类名单看不到它，
   * 但 turnDiff 能看到结果。只在本回合有成功工具时参与触发，避免无关变更误伤纯问答。
   */
  readonly workspaceChanged?: boolean | undefined;
}

/** 引用检查结果。 */
export interface CitationVerdict {
  /** 是否放行：纯问答 / 无文本 / 有引用 均为 true。 */
  readonly ok: boolean;
  /** 未通过原因（`ok === false` 时给出；运行时文案走 `KernelTexts`）。 */
  readonly reason?: string | undefined;
}

/**
 * 「可机械定位的引用」形态表（任一命中即算有引用）。
 *
 * 保守取向：宁可把某些生僻引用形态漏判成「无引用」（只影响完成状态标记），也不把普通
 * 叙述误判成引用。因此要求扩展名至少 2 字符（排除 `e.g.` / `i.e.`）且必须有目录分隔符
 * 才能走「路径」判据；裸文件名单独一条，覆盖 `package.json` / `README.md` 这类根级产物。
 */
const CITATION_PATTERNS: readonly RegExp[] = [
  // URL：协议头必须显式，避免把普通句号、域名后缀当链接。
  /https?:\/\/[^\s<>"'`]+/u,
  // 带目录的路径：`src/a.ts` / `.\a.ts` / `C:\ws\a.ts`（扩展名 ≥ 2 字符）。
  /[\w@.~+-]+(?:[\\/][\w@.~+-]+)*[\\/][\w@.~+-]*\.[A-Za-z][A-Za-z0-9]{1,9}/u,
  // 仓库根级固定文件：`README.md` / `package.json` 这类无目录的产物。
  // 不再用泛化的「任意 a.b」裸文件名：那会把 `Node.js` / `example.com` 误判成引用（R10 review）。
  /\b(?:README|CHANGELOG|LICENSE|AGENTS|NOTICE)\.(?:md|txt)\b|\bpackage\.json\b/u,
  // `file:line[:col]`：覆盖 `a.c:12` 这类 1 字符扩展名。
  /\b[\w@.~+-]+\.[A-Za-z][A-Za-z0-9]{0,9}:\d+(?::\d+)?/u,
];

/**
 * 「结果 id」形态：`前缀_字母数字串`（`spill_xxx` / `call_xxx` / `job_xxx`）或
 * ≥ 8 位十六进制（提交号 / 内容哈希）。
 *
 * 该类 token **不能单独**作为引用证据：必须能在成功工具输出里找到同一 token 才算数
 * （见 `CitationChecker.quotesKnownResultId`）。
 */
const RESULT_ID_PATTERN =
  /\b(?:spill|job|call|checkpoint|ckpt|patch)_[A-Za-z0-9]{2,}\b|\b[0-9a-f]{8,}\b/gu;

/**
 * 结论引用检查器（纯静态：无状态、无 I/O、同输入同输出）。
 */
export class CitationChecker {
  /** 触发面：文件写类工具的 string 视图（名单本体在 contracts 的 `FILE_WRITE_TOOL_NAMES`）。 */
  private static readonly FILE_WRITE_TOOLS: ReadonlySet<string> = new Set<string>(
    FILE_WRITE_TOOL_NAMES,
  );

  private constructor() {}

  /**
   * 判定收尾文本是否给出了可复核引用。
   *
   * @param input 收尾文本与本回合成功工具结果。
   * @returns `ok: true` 表示放行（无文件写类成功 / 无文本 / 有引用）；否则给出原因。
   */
  public static check(input: CitationInput): CitationVerdict {
    const text = input.finalText?.trim() ?? '';
    if (text === '') {
      // 无文本不是「零引用」，是「还没结论」：兜底总结与空响应重试已有处置，不重复惩罚。
      return { ok: true };
    }
    const writers = CitationChecker.fileWriteTools(input.successes);
    const changedByOtherTool = input.workspaceChanged === true && input.successes.length > 0;
    if (writers.length === 0 && !changedByOtherTool) {
      // 纯问答 / 只读 / 非落盘工具（shell 且工作区无变更）：引用不是义务，不触发检查。
      return { ok: true };
    }
    if (CitationChecker.hasCitation(text, input.successes)) {
      return { ok: true };
    }
    const triggerNames =
      writers.length > 0 ? writers : CitationChecker.distinctNames(input.successes);
    return {
      ok: false,
      reason: KernelTexts.get('citationChecker.check.reason.1', {
        arg0: triggerNames.join(', '),
      }),
    };
  }

  /**
   * 去重后的成功工具名（保持出现顺序，最多 5 个）。
   * @param successes 成功工具结果视图。
   * @returns 工具名数组。
   */
  private static distinctNames(successes: readonly CitationSuccess[]): readonly string[] {
    const names: string[] = [];
    for (const success of successes) {
      if (!names.includes(success.toolName)) names.push(success.toolName);
    }
    return names.slice(0, 5);
  }

  /**
   * 筛出成功的**文件写类**工具名（去重、保持出现顺序）。
   * @param successes 成功工具结果视图。
   * @returns 文件写类工具名；没有时为空数组（= 不触发引用检查）。
   */
  private static fileWriteTools(successes: readonly CitationSuccess[]): readonly string[] {
    const names: string[] = [];
    for (const success of successes) {
      if (!CitationChecker.FILE_WRITE_TOOLS.has(success.toolName)) {
        continue;
      }
      if (!names.includes(success.toolName)) {
        names.push(success.toolName);
      }
    }
    return names;
  }

  /**
   * 文本里是否至少有一条可机械定位的引用。
   * @param text 收尾文本（已去首尾空白）。
   * @param successes 成功工具结果视图（结果 id 核对用）。
   * @returns 有引用为 true。
   */
  private static hasCitation(
    text: string,
    successes: readonly CitationSuccess[],
  ): boolean {
    return (
      CITATION_PATTERNS.some((pattern) => pattern.test(text)) ||
      CitationChecker.quotesKnownResultId(text, successes)
    );
  }

  /**
   * 文本里是否存在**真实出现过**的结果 id（在某个成功工具输出里能找到同一 token）。
   * @param text 收尾文本（已去首尾空白）。
   * @param successes 成功工具结果视图。
   * @returns 引用了真实结果 id 为 true。
   */
  private static quotesKnownResultId(
    text: string,
    successes: readonly CitationSuccess[],
  ): boolean {
    const ids = text.match(RESULT_ID_PATTERN) ?? [];
    if (ids.length === 0) {
      return false;
    }
    return ids.some((id) =>
      successes.some((success) => success.output?.includes(id) === true),
    );
  }
}
