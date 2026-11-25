
/**
 * @beta
 * 外部 CLI worker 规格：`<name>=<command line>`。
 *
 * 与任何厂商解耦：用户传什么命令，就以什么命令执行任务（任务文本作为最后一个参数追加）。
 * 适用于接受「任务文本」位置参数的外部 agent CLI；也支持 `claude -p` 这类需要固定前置
 * 参数的命令行（`--worker-external c="claude -p"` ⇒ `claude -p "<task>"`）。
 */
export interface ExternalCliWorkerSpec {
  /** worker 名（`=` 左侧；仅字母/数字/下划线/连字符）。 */
  readonly name: string;
  /** 可执行命令（命令行第一个 token）。 */
  readonly command: string;
  /** 固定前置参数（命令行其余 token，按原顺序放在任务文本之前）。 */
  readonly args: readonly string[];
}
