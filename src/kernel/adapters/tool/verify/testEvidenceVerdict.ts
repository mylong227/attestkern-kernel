import { TestCountParser } from './testCountParser.ts';
import type { TestCountReport } from './testCountParser.ts';

/**
 * 「退出码 0 是否等于验证通过」的**单一判据源**（2026-12-12 CR R4/p19-3）。
 *
 * 背景：`TurnEndCompletionGate.unverifiedOf` 曾独占「零测试 ≠ 通过 / 计数与退出码不一致」
 * 判据，而父会话在写时自验证开启时走 `kind:'status'`（只读 `SelfVerifyingToolPort.lastFailure`），
 * 后者只看 `exitCode !== 0` ⇒ `exit 0 + # tests 0` 在父会话路径上被当成通过。
 *
 * 现在两个消费点（`SelfVerifyingToolPort.runTests` 与 `TurnEndCompletionGate`）都调用本类，
 * 判据只有一份；各自只负责加自己的前缀与是否落 `lastFailure`。
 */
export class TestEvidenceVerdict {
  /**
   * @param report 计数报告。
   * @param command 实际执行的验证命令（回灌文本里要给出可执行线索）。
   */
  private constructor(
    private readonly report: TestCountReport,
    private readonly command: string,
  ) {}

  /**
   * 解析一次命令输出。
   * @param command 实际执行的命令文本。
   * @param output 合并后的输出文本。
   * @returns 判据实例。
   */
  public static of(command: string, output: string): TestEvidenceVerdict {
    return new TestEvidenceVerdict(TestCountParser.parse(command, output), command);
  }

  /** 计数报告（供消费点写入摘要/遥测）。 */
  public get counts(): TestCountReport {
    return this.report;
  }

  /**
   * 退出码为 0 时仍**不得**判为通过的原因。
   *
   * 只认显式证据：拿不到汇总行（日志被截断 / 命令不是测试运行器）时返回 undefined，
   * 避免把增强做成环境检测器。
   * @returns 可回灌的拦截文本；无证据时为 undefined。
   */
  public blocker(): string | undefined {
    if (this.report.zeroEvidence) {
      return (
        `验证命令**一条测试都没跑**（零测试 ≠ 通过，runner=${String(this.report.runner)}）：${this.command}\n` +
        `请确认验证命令的路径/过滤器没有落空（例如 glob 未匹配到任何测试文件、构建产物缺失），` +
        `并在结论里如实说明"未验证"或修好路径后重试。`
      );
    }
    if (this.report.failed > 0) {
      return (
        `验证命令报告了 ${String(this.report.failed)} 个失败用例，但退出码为 0：${this.command}\n` +
        `（解析：total=${String(this.report.total)} passed=${String(this.report.passed)} failed=${String(this.report.failed)}）` +
        ` 退出码与计数不一致时以**计数**为准，请先查清为何未以非零退出。`
      );
    }
    return undefined;
  }
}
