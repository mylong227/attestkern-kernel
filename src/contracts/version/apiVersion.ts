export const API_VERSION = '0.1.0' as const;

/** API 版本字面量类型，供调用方做编译期契约断言。 */
export type ApiVersion = typeof API_VERSION;
