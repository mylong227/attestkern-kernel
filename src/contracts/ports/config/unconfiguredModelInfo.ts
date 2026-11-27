/**
 * 「路由条目缺凭据」时交给宿主的描述信息（`OmniHarnessConfig.unconfiguredModel` 的入参）。
 *
 * ## 为什么需要（2026-11-27 真机故障）
 *
 * 常驻服务（`serve`）的原则是：**配置不全也要起得来**，用户先打开界面、再去设置页补 Key。
 * 主模型路径早已这么做了（宿主可注入「未配置占位模型」，只在真正生成时才报错），但
 * `modelRouter` 的条目在装配期直接抛 `ConfigError` ⇒ 侧车在就绪前退出 ⇒ 整个应用弹
 * 「启动失败」并退出，用户连设置页都进不去（配置把启动反向卡死）。
 *
 * 现在内核把「缺凭据」的处理**交还宿主**：宿主提供本工厂即得到 fail-soft 装配（返回占位端口），
 * 不提供则保持 fail-closed（抛带下一步动作的 `ConfigError`）——库的默认语义不变。
 */
export interface UnconfiguredModelInfo {
  /** 条目实际使用的底层适配器标识（如 `openai`）。 */
  readonly adapter: string;
  /** 条目声明的模型名（用于错误文案，说明用户本来要用的模型）。 */
  readonly model: string;
  /** 该适配器读取凭据的环境变量名；没有声明时为 undefined。 */
  readonly apiKeyEnv: string | undefined;
}
