/**
 * 单张图像输入（URL 或 base64，供多模态截图/UI 理解，#B1）。
 *
 * 2026-11-07 审计 P2：旧形状三个字段全可选 ⇒ `{}` 也是合法 `ImageContent`，下游只能
 * 靠运行期 `url/data` 分支兜底。改为「url 或 data 至少一个」的判别联合：两者都给时
 * 以 url 优先（既有适配器口径），两者都缺在**类型层**即被拒。
 */
export type ImageContent =
  | {
      /** http(s) / file:// / data URI。 */
      readonly url: string;
      /** 与 url 互斥（同时给出时适配器以 url 为准）。 */
      readonly data?: undefined;
      /** MIME 类型，如 'image/png'。 */
      readonly mediaType?: string;
    }
  | {
      readonly url?: undefined;
      /** base64 编码（需配合 mediaType）。 */
      readonly data: string;
      /** MIME 类型，如 'image/png'。 */
      readonly mediaType?: string;
    };
