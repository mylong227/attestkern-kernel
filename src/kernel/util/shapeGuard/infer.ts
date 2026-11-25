
/** 从组合子提取已收窄的类型（objectOf 推断用）。 */
export type Infer<C> = C extends (value: unknown) => value is infer T ? T : never;
