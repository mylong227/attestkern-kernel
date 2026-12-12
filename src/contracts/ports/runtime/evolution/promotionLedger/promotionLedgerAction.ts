
/**
 * 台账条目动作。
 *
 * - `snapshot`：晋升前全量快照；`promote`：晋升；`rollback`：回滚（Wave A 三型）；
 * - `governance`：**资产治理状态变更**（信任档/隔离档/生命周期，Wave B ADR-0009）——
 *   与 `promote` 同链但语义不同：「生效了什么」不等于「改了什么档位」，混记会让追责读不出来；
 * - `pack-install`：**签名资产包安装**（Wave D ADR-0011）——外来资产的入册事件，逐资产一条
 *   （Ω-2：任何资产变更 = 链上一个条目）；
 * - `pack-uninstall`：**资产包安装的补偿动作**——入账中途失败时，为每条已成功入账的
 *   `pack-install` 写一条等量补偿（逐条抵消，链上可读出「装了几条、撤了几条」）。
 *   与 `rollback` 分开：`rollback` 是快照级时间旅行（只认 `snapshot` 条目），
 *   本动作是**同一批安装事务内的定点撤销**，不能混用（混用会让审计把补偿读成回滚）。
 */
export type PromotionLedgerAction =
  'snapshot' | 'promote' | 'rollback' | 'governance' | 'pack-install' | 'pack-uninstall';
