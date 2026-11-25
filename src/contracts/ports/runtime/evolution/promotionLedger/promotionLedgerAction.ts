
/**
 * 台账条目动作。
 *
 * - `snapshot`：晋升前全量快照；`promote`：晋升；`rollback`：回滚（Wave A 三型）；
 * - `governance`：**资产治理状态变更**（信任档/隔离档/生命周期，Wave B ADR-0009）——
 *   与 `promote` 同链但语义不同：「生效了什么」不等于「改了什么档位」，混记会让追责读不出来；
 * - `pack-install`：**签名资产包安装**（Wave D ADR-0011）——外来资产的入册事件，逐资产一条
 *   （Ω-2：任何资产变更 = 链上一个条目）。
 */
export type PromotionLedgerAction =
  'snapshot' | 'promote' | 'rollback' | 'governance' | 'pack-install';
