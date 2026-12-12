/**
 * 授权台账写入失败的机读码。
 *
 * `LEDGER_WRITE_FAILED` = 落盘/锁竞争；`DUPLICATE_AUTHORIZATION` = 该 `dec:<callId>` 已被
 * **历史签发**占用（合成 id 撞车）。两者处置完全不同（R4/p11-2）。
 */
export type StepAuthorizationLedgerCode = 'LEDGER_WRITE_FAILED' | 'DUPLICATE_AUTHORIZATION';
