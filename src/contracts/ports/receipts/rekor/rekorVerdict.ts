import type { RekorProblemCode } from './rekorProblemCode.ts';

/** 真实 Rekor 条目离线复核结论（判别联合：通过给证据，失败给机读码）。 */
export type RekorVerdict =
  | {
      readonly valid: true;
      /** 重算叶哈希（hex），应等于 uuid。 */
      readonly leafHash: string;
      /** 由包含证明重算的 Merkle 根（hex）。 */
      readonly recoveredRoot: string;
      /** 校验点声明的树大小。 */
      readonly treeSize: number;
    }
  | {
      readonly valid: false;
      /** 首个失败问题码（验证按固定顺序短路）。 */
      readonly code: RekorProblemCode;
      /** 可行动的人类可读说明。 */
      readonly reason: string;
    };
