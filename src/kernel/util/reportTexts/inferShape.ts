
/** 从形状守卫提取已收窄类型。 */
export type InferShape<C> = C extends (value: unknown) => value is infer T ? T : never;
