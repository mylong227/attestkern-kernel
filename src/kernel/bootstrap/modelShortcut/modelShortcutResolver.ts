import type { ProviderPresetConfig } from "../../../contracts/ports/config/providerPresetConfig.ts";
import type { ModelPort } from "../../../contracts/ports/model/model.ts";
import {
  createModelAdapterRegistry,
  type ModelAdapterRegistry,
  type ModelAdapterSpec,
} from "../../adapters/model/modelAdapterRegistry.ts";
import { KernelEnv } from "../../config/kernelEnv.ts";
import { providerPresets } from "../../config/providerPresets.ts";
import type { ShortcutTarget } from "../modelShortcut/shortcutTarget.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/**
 * 厂商一键接线解析器（M115，R20 好用收口轮）。
 *
 * `AttestKernel.create({ model: 'deepseek' })` / `{ model: 'deepseek:deepseek-v4-flash' }`：
 * 字符串快捷 = 「厂商预设 id（可选 `:模型名` 覆盖）」，解析链全部复用既有单一真源——
 * 预设数据 `defaults/providers.json`（{@link providerPresets} 单例，应用 UI/CLI 同源）、
 * 适配器构造表 `ModelAdapterRegistry`（组合根注入，唯一允许 `new` 各适配器的表）、
 * 凭据 env 命名 `<厂商 id 大写>_API_KEY`（`DEEPSEEK_API_KEY` 等业界惯例）。
 *
 * 自定义网关 / 完整适配器参数仍走 `ModelPort` 直接构造——快捷串只覆盖
 * 「预设 + env 凭据」主流形状，不承载 `requestTimeoutMs` 等细粒度选项
 * （那是端口构造器的职责，见原 RESEARCH-2026-11S.md §4 诚实边界（随 R22 文档清偿退役——git 历史可溯））。
 */
export class ModelShortcutResolver {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 把 `model` 快捷串解析为模型端口。
   * @param shortcut `'厂商id'` 或 `'厂商id:模型名'`（模型名可含冒号，如 ollama 的 `qwen3:8b`——按**第一个**冒号切分）。
   * @param overrides 厂商预设覆盖（`attestkern.json` 的 `providerPresets` 同形；同 id 整条替换，新 id 追加）。
   * @returns 就绪的模型端口（未发起任何网络请求——连通性由首次调用时判）。
   * @throws Error 未知厂商（列出可用 id）/ 需钥厂商缺 env（点名环境变量）/ 快捷串为空。
   */
  public static resolve(
    shortcut: string,
    overrides?: readonly ProviderPresetConfig[],
    adapters: ModelAdapterRegistry = createModelAdapterRegistry(),
  ): ModelPort {
    const target = ModelShortcutResolver.targetOf(shortcut, overrides);
    // 预设层已把 `adapter` 校验为 openai / anthropic / responses，而注册表是
    // `Record<ModelAdapterId, …>` 全量表（编译期逐项锁死）⇒ 此处查找恒有值；
    // 断言只为去掉结构不可达的兜底分支（真正的 fail-closed 在预设校验层）。
    const spec = adapters.get(target.preset.adapter) as ModelAdapterSpec;
    return spec.create({
      baseUrl: target.preset.baseUrl,
      model: target.modelId,
      ...(target.preset.needsKey ? { apiKey: ModelShortcutResolver.apiKeyOf(target.preset) } : {}),
    });
  }

  /**
   * 切分快捷串并查预设：`'deepseek'` → 预设缺省模型；`'deepseek:x'` → 覆盖模型。
   * @param shortcut 原始快捷串。
   * @param overrides 厂商预设覆盖（可缺省）。
   * @returns 命中的预设与生效模型名。
   * @throws Error 快捷串为空 / 未知厂商（报错列出全部可用 id）。
   */
  private static targetOf(shortcut: string, overrides?: readonly ProviderPresetConfig[]): ShortcutTarget {
    const normalized = shortcut.trim();
    if (normalized === '') {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `model 快捷串为空——格式：'厂商id' 或 '厂商id:模型名'（如 'deepseek' / 'deepseek:deepseek-v4-flash'）`);
    }
    const sep = normalized.indexOf(':');
    const providerId = sep === -1 ? normalized : normalized.slice(0, sep);
    const modelOverride = sep === -1 ? undefined : normalized.slice(sep + 1);
    const preset = providerPresets.byId(providerId, overrides);
    if (preset === undefined) {
      throw new AttestError(ErrorCode.NOT_FOUND, 
        `model 快捷串的厂商「${providerId}」不存在——可用厂商：${providerPresets.resolve(overrides).map((entry) => entry.id).join(' / ')}（自定义网关请直接构造 ModelPort 传入 model）`,
      );
    }
    return {
      preset,
      modelId: modelOverride !== undefined && modelOverride !== '' ? modelOverride : preset.defaultModel,
    };
  }

  /**
   * 解析需钥厂商的凭据：env `<厂商 id 大写>_API_KEY`（缺 Key fail-closed，点名变量名）。
   * @param preset 命中的厂商预设。
   * @returns env 中的 API 密钥。
   * @throws Error 环境变量未设置或为空。
   */
  private static apiKeyOf(preset: ProviderPresetConfig): string {
    const envName = `${preset.id.toUpperCase()}_API_KEY`;
    const value = KernelEnv.current()[envName];
    if (typeof value !== 'string' || value === '') {
      throw new AttestError(ErrorCode.NOT_CONFIGURED, `厂商「${preset.id}」需要 API 密钥——设置环境变量 ${envName} 后重试（自定义凭据请直接构造 ModelPort 传入 model）`);
    }
    return value;
  }
}
