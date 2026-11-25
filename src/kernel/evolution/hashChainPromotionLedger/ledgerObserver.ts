
/**
 * 台账观测回调（EVOLVIX_SPEC §观测行 声明的 `evolution.ledger.*` 注入点）：
 * 空实现即静音；缺省写共享 logger。观测**尽力而为**——回调抛错不得连累治理写入。
 */
export type LedgerObserver = (msg: string, fields: Record<string, unknown>) => void;
