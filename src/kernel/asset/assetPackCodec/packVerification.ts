import type { PackPublisher } from '../../../contracts/ports/asset/assetPack/packPublisher.ts';

/** 验签结论（fail-closed：失败必带可行动原因）。 */
export type PackVerification =
  | {
      readonly ok: true;
      readonly publisher: PackPublisher;
      readonly signed: boolean;
      /**
       * 发布者是否**对上了外部信任根**（2026-11-07 审计 P1-4）。
       *
       * `signed:true` 只证明「包内公钥对应的私钥签了这份正文」，**不证明这把公钥是谁的**——
       * 自签包同样 `signed:true`。只有调用方提供信任根（publisher runtimeId → 公钥）且逐字
       * 匹配时 `anchored` 才为 true，安装器据此决定信任档（自签只能拿最外部档）。
       */
      readonly anchored: boolean;
    }
  | { readonly ok: false; readonly reason: string };
