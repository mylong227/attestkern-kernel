
/** 发布者信任根：runtimeId → ssh-ed25519 公钥（由调用方显式提供；缺省则一切都是自签）。 */
export type PublisherTrust = Readonly<Record<string, string>>;
