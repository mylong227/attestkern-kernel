import type { RoutePrice } from '../../../contracts/ports/model/model.ts';
import { builtinDefaults } from '../../util/api/defaults.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';
export type { PriceResolution } from "./routePricing/priceResolution.ts";
export type { PriceSource } from "./routePricing/priceSource.ts";
export type { UnpricedDefault } from "./routePricing/unpricedDefault.ts";

import type { PriceResolution } from "./routePricing/priceResolution.ts";
import type { UnpricedDefault } from "./routePricing/unpricedDefault.ts";

/** 单档价目形状：三个必填有限数 + 两个可选缓存价（语义复核另查非负）。 */
const ROUTE_PRICE_SHAPE = Shape.objectOf({
  inputPer1M: Shape.isNumber,
  outputPer1M: Shape.isNumber,
  cachedInputPer1M: Shape.optional(Shape.isNumber),
  cacheWriteInputPer1M: Shape.optional(Shape.isNumber),
});

/**
 * RoutePricing —— 由本文件原顶层函数归并而来（每个方法对应一个原函数，语义与签名逐字保留）。
 */
export class RoutePricing {
  /**
   * @beta
   * 把用户自定义定价表叠到默认表之上（用户表优先）。
   */
  public static mergeRoutePricing(custom?: Record<string, RoutePrice>): Map<string, RoutePrice> {
    const merged = new Map<string, RoutePrice>();
    for (const [key, value] of Object.entries(DEFAULT_ROUTE_PRICING)) {
      merged.set(key, value);
    }
    if (custom !== undefined) {
      for (const [key, value] of Object.entries(custom)) {
        merged.set(key, value);
      }
    }
    return merged;
  }

  /**
   * @beta
   * 解析模型价目：精确匹配 → 最长前缀匹配 → 兜底价。**匹配规则只有这一处实现**。
   *
   * 抽取动机（防漂移）：此前「最长前缀」这段规则写在 `CostBudget.priceFor` 里，而"这个模型
   * 到底有没有价目"只能靠外部再写一遍同样的循环来猜——两处实现迟早漂移。现由本方法同时给出
   * 价格与来源，`CostBudget.priceFor` 退化为一行委派。
   * @param model 模型标识（允许带版本后缀，前缀匹配取最长命中）。
   * @param pricing 生效价目表。
   * @param fallback 未命中时的兜底价。
   * @returns 价格、命中的键（未命中为 null）与来源。
   */
  public static resolve(
    model: string,
    pricing: ReadonlyMap<string, RoutePrice>,
    fallback: RoutePrice,
  ): PriceResolution {
    const exact = pricing.get(model);
    if (exact !== undefined) {
      return { price: exact, key: model, source: 'exact' };
    }
    let best: RoutePrice | undefined;
    let bestKey: string | null = null;
    let bestLen = -1;
    for (const [key, price] of pricing) {
      if (model.startsWith(key) && key.length > bestLen) {
        best = price;
        bestKey = key;
        bestLen = key.length;
      }
    }
    if (best === undefined || bestKey === null) {
      return { price: fallback, key: null, source: 'fallback' };
    }
    return { price: best, key: bestKey, source: 'prefix' };
  }

  /**
   * @beta
   * 读取并校验 `defaults/pricing.json`（价目表 + 兜底价的单一来源，2026-12-12 CR P2-10）。
   *
   * 为什么下沉成数据：价格是**随厂商变化的策略数据**，不是逻辑；改一条单价不该改代码重发。
   * fail-closed：文件缺失 / 顶层非法 / 任一条目形状不符或出现负价即抛错——价目表静默退化成
   * 兜底价会让硬预算熔断过晚（本文件下方注释记录过 Anthropic 档低估 3×/5× 的实测）。
   * @param raw `defaults/pricing.json` 的原始内容。
   * @returns 已校验的价目表与兜底价。
   * @throws AttestError 结构非法或存在负价时（`CONFIG_ERROR`）。
   */
  public static loadPricing(raw: unknown): {
    readonly routePricing: Record<string, RoutePrice>;
    readonly fallbackPrice: RoutePrice;
  } {
    if (!Shape.isObject(raw)) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, 'defaults/pricing.json 顶层应为对象');
    }
    const fallback = raw['fallbackPrice'];
    if (!ROUTE_PRICE_SHAPE(fallback)) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, 'defaults/pricing.json 缺少合法的 fallbackPrice');
    }
    const table = raw['routePricing'];
    if (!Shape.isObject(table)) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, 'defaults/pricing.json 缺少合法的 routePricing 表');
    }
    const routePricing: Record<string, RoutePrice> = {};
    for (const [model, price] of Object.entries(table)) {
      if (!ROUTE_PRICE_SHAPE(price)) {
        throw new AttestError(ErrorCode.CONFIG_ERROR, `defaults/pricing.json 的 routePricing["${model}"] 形状非法`);
      }
      if (RoutePricing.hasNegativePrice(price)) {
        throw new AttestError(ErrorCode.CONFIG_ERROR, `defaults/pricing.json 的 routePricing["${model}"] 含负价`);
      }
      routePricing[model] = price;
    }
    if (RoutePricing.hasNegativePrice(fallback)) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, 'defaults/pricing.json 的 fallbackPrice 含负价');
    }
    return { routePricing, fallbackPrice: fallback };
  }

  /**
   * 任一计价字段为负即非法（价格是成本，负值只能来自数据错误）。
   * @param price 已过形状守卫的价目。
   * @returns 存在负值为 true。
   */
  private static hasNegativePrice(price: RoutePrice): boolean {
    return [price.inputPer1M, price.outputPer1M, price.cachedInputPer1M, price.cacheWriteInputPer1M].some(
      (value) => value !== undefined && value < 0,
    );
  }

  /**
   * @beta
   * 该模型是否命中了一条**明确的**未定价登记（出货默认族，见 {@link UNPRICED_DEFAULT_FAMILIES}）。
   *
   * 规则与价目表一致（最长前缀），故 `qwen-plus` 命中的是登记键 `qwen`。
   * @param model 模型标识。
   * @returns 命中的登记项（含理由）；未登记时为 null。
   */
  public static unpricedDefaultFor(model: string): UnpricedDefault | null {
    let best: UnpricedDefault | null = null;
    let bestLen = -1;
    for (const [key, reason] of Object.entries(UNPRICED_DEFAULT_FAMILIES)) {
      if (model.startsWith(key) && key.length > bestLen) {
        best = { key, reason };
        bestLen = key.length;
      }
    }
    return best;
  }
}

/**
 * @beta
 * 默认路由定价表（#S29，单位 USD / 百万 token）——数据在 `defaults/pricing.json`。
 *
 * 仅供成本计量参考，非计费凭据；前缀匹配生效（如 `gpt-4o-2024-...` → `gpt-4o`）。
 * `cachedInputPer1M`（P5）为「提示缓存命中」的输入单价；缺该项视为「无缓存价」，
 * 命中 token 按 `inputPer1M` 计（不打折）。
 *
 * 改单价 = 改数据文件，不再改代码；判据 `routePricingDefaults.test.ts` 核对本表覆盖全部
 * 出货默认模型（或落在 {@link UNPRICED_DEFAULT_FAMILIES} 登记里）。
 */
const BUILTIN_PRICING = RoutePricing.loadPricing(builtinDefaults.json('pricing'));

/** 默认路由定价表（只读视图；来源 `defaults/pricing.json`）。 */
export const DEFAULT_ROUTE_PRICING: Readonly<Record<string, RoutePrice>> = BUILTIN_PRICING.routePricing;

/** 兜底定价（未知模型；来源 `defaults/pricing.json`）。 */
export const DEFAULT_FALLBACK_PRICE: RoutePrice = BUILTIN_PRICING.fallbackPrice;

/**
 * @beta
 * 出货默认里**故意不登记价格**的模型族（键 = 模型名或前缀，匹配规则同价目表）。
 *
 * ## 这份登记表解决什么
 *
 * 兜底价的方向性错误：它既可能低估（Claude 档 3/15 ⇒ 低估 3×/5× ⇒ 硬预算**熔断过晚**），
 * 也可能高估（国产廉价档 ⇒ 熔断过早）。对**出货默认**而言，这两种都不可接受，而本仓
 * 离线拿不到可靠单价的模型又确实存在——所以这里不给"猜一个数字"，而是要求**逐个显出决策**：
 * 要么进价目表，要么进这张表并写明理由。判据会核对出货默认全部落在两者之一，
 * 新增厂商预设时若两边都没有，门禁当场变红（而不是静默按兜底价算钱）。
 *
 * ## 边界（诚实登记）
 *
 * 登记 ≠ 修正：这些族的成本估算**仍按兜底价**，只是运行期会经 `BudgetSnapshot.unpricedModels`
 * 与 `budget_status` 工具如实自报"本次估算的单价来自兜底价"。要真正修正，需要补上可核对的单价。
 */
export const UNPRICED_DEFAULT_FAMILIES: Readonly<Record<string, string>> = {
  // 2026-10-11：原先登记 8 个族，本轮把**查得到公开价目**的都填进了 DEFAULT_ROUTE_PRICING
  // （deepseek-v4 / moonshot-v1 / glm-4.5 / gemini-2.5 / claude-3-5-haiku / gpt-4.1 /
  // qwen 云端明确档位）。剩下这几个仍**不给数字**，理由更新为「实际查过什么」：
  // 2026-10-15 复核：原 `kimi-k2` 登记项**已删除**——厂商模型列表页明文写着 k2 系列
  // （含 kimi-k2-turbo-preview / kimi-k2-0905-preview）已于 2026-05-25 下线、moonshot-v1 系列
  // 已于 2026-08-31 下线 ⇒ 它们**不再出货**（`defaults/providers.json` 的 moonshot 预设已迁移到
  // kimi-k2.6 / kimi-k2.7-code / kimi-k3，三者都有厂商直连单价）。"不定价"的前提是没有现役型号，
  // 而不是给一个已下线的名字留一条理由——留着会让判据③（登记项必须被出货模型命中）失真。
  'glm-4-plus':
    `智谱 GLM-4-plus：① 官方模型概览页的**现役 9 款核心模型**里没有它（现役为 GLM-5.3 / 5.3-Flash / ` +
    `5.3-FlashX / 5.2 等），属上一代；② 官方 GLM-4 文档页虽给出「5 元 / 百万 Tokens」，但那是**人民币**` +
    `且是**单档数字**，而本表口径是 **USD / 百万 token 且分输入与输出**——两者不可直接换算（要引入汇率` +
    `假设，且缺输出价）⇒ 不猜数字。`,
  'qwen3-coder-plus':
    `通义 qwen3-coder-plus：聚合价目库（坐标见 PRICE_SOURCES）里**有条目但成本字段为空**` +
    `（\`dashscope/qwen3-coder-plus\` 与 \`...-2025-07-22\` 两条的 in/out 均无值；同一批的 ` +
    `\`qwen3-coder-flash\` 亦然）⇒ 库侧没有可用数字，官方 dashscope 计费页为 JS 渲染、本机取不到正文 ⇒ 不猜。`,
  qwen:
    `裸前缀 qwen：同名模型既可能跑在 dashscope（付费）也可能跑在本地 ollama（边际成本≈0），` +
    `模型名区分不了计费方 ⇒ **不按 0 计**（宁高勿低）。注意：明确档位（qwen-max / qwen-plus /` +
    `qwen-turbo）已有真实单价并落在价目表；本键只兜住「只写了 qwen 且无法定档」的名字。`,
};

/**
 * 价目来源登记（2026-10-11）：给本轮新填的单价留一条**可复核**的来源。
 * （表本体已迁到 `defaults/pricing.json`；本登记是**数据出处**的说明，仍留在代码侧。）
 *
 * ## 为什么固定到 blob SHA
 *
 * 公开价目页会改；只写「来自某网站」无法复核。这里记的是 GitHub API 的 git blob 引用
 * （`/git/blobs/<sha>`）——同一个 SHA 的内容**逐字节不变**，任何人可复算。
 *
 * ## 来源口径（诚实登记）
 *
 * 本机环境里**厂商官方定价页不可达**，实测：
 *  · `platform.openai.com/docs/pricing` → HTTP 403（Cloudflare 拦截）；
 *  · `ai.google.dev/gemini-api/docs/pricing` → fetch failed；
 *  · `raw.githubusercontent.com` 直取亦失败（早前轮次已记录）。
 * 故本轮用**公开聚合价目库** LiteLLM 的 `model_prices_and_context_window.json`，并逐条取
 * **厂商直连条目**（`litellm_provider` 为 deepseek / moonshot / zai / dashscope / gemini / openai
 * 的那一条），而不是转售档（azure / bedrock / fireworks 等）。
 * 例外一处已在 note 里注明：3.5 Haiku 在库里**没有 anthropic 直连条目**，取的是同型号 id 的
 * bedrock 档（0.8/4.0，与厂商公开价一致，但来源是转售档）。
 *
 * 这不是「权威来源」，是**可复核来源**；官方页可达时应替换并更新本登记。
 */
export const PRICE_SOURCES: Readonly<
  Record<string, { readonly ref: string; readonly note: string }>
> = {
  '2026-10-11-litellm-snapshot': {
    // 取回方式（地址写在注释里：`src/**` 的**代码行**不得出现硬编码地址，见
    // `tests/unit/endpointDefaults.test.ts` ⑤ 反硬编码守卫）：
    //   https://api.github.com/repos/BerriAI/litellm/git/blobs/780adab42ab7e028f2e04faf8b68b67af4dc3813
    ref: 'repo:BerriAI/litellm@780adab42ab7e028f2e04faf8b68b67af4dc3813#path=model_prices_and_context_window.json',
    note:
      `LiteLLM model_prices_and_context_window.json（4042 条）。取厂商直连条目：` +
      `deepseek(flash 0.30/1.20 cache 0.006；pro 1.32/3.96 cache 0.044)、` +
      `moonshot(moonshot-v1 8k/32k/128k = 0.20/2.00、1.00/3.00、2.00/5.00)、` +
      `zai(glm-4.5 0.60/2.20；air 0.20/1.10；flash 0/0)、` +
      `dashscope(qwen-max 1.60/6.40；plus 0.40/1.20；turbo 0.05/0.20)、` +
      `gemini(2.5-pro 1.25/10 cache 0.125；flash 0.30/2.50 cache 0.03；` +
      `flash-lite 0.10/0.40 cache 0.01)、openai(gpt-4.1 2.00/8.00 cache 0.50)、` +
      `bedrock(claude-3-5-haiku 0.80/4.00 cache 0.08 —— 见上方「例外一处」)。`,
  },
  '2026-10-15-litellm-snapshot': {
    // 取回方式（地址写在注释里：`src/**` 的**代码行**不得出现硬编码地址）：
    //   https://api.github.com/repos/BerriAI/litellm/git/blobs/1cdad96a076fcf035ce39184a42835ff3ba8fe98
    ref: 'repo:BerriAI/litellm@1cdad96a076fcf035ce39184a42835ff3ba8fe98#path=model_prices_and_context_window.json',
    note:
      `LiteLLM model_prices_and_context_window.json（4125 条；源提交 71e508b65dc4246f059777836f8ebe12f6ecf3a7）。` +
      `**厂商直连复核**：2026-10-11 那批 17 个键逐项重查，**数值与旧快照完全一致**（deepseek-v4 flash 0.30/1.20 ` +
      `cache 0.006、pro 1.32/3.96 cache 0.044；moonshot-v1 8k/32k/128k = 0.20/2.00、1.00/3.00、2.00/5.00；` +
      `zai glm-4.5 0.60/2.20、air 0.20/1.10、flash 0/0；dashscope qwen-max 1.60/6.40、plus 0.40/1.20、` +
      `turbo 0.05/0.20；gemini 2.5-pro 1.25/10 cache 0.125、flash 0.30/2.50 cache 0.03、flash-lite 0.10/0.40 ` +
      `cache 0.01；gpt-4.1 2.00/8.00 cache 0.50），故旧条目仍有效、本条目是**复核与新增**。` +
      `新增三个 Moonshot 现役型号的厂商直连价（\`moonshot/*\`）：kimi-k2.6 0.95/4.00 cache 0.16、` +
      `kimi-k2.7-code 0.95/4.00 cache 0.19、kimi-k3 3.00/15.00 cache 0.30。` +
      `**边界一处**：\`kimi-k2.7-code-highspeed\` 无厂商直连条目（仅转售档）⇒ 不进预设、不单独定价，` +
      `它会**前缀命中** kimi-k2.7-code 那一行（真价约 1.90/8.00，故仍属偏低但比兜底价更接近）。` +
      `**唯一例外仍是 3.5 Haiku**（旧条目已注明：库里无 anthropic 直连条目，取 bedrock 同型号档）。`,
  },
};
