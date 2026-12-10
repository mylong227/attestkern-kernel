/** A2A 1.0 AgentCard；接口地址和版本由 supportedInterfaces 声明。 */
export interface A2aAgentCard {
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly supportedInterfaces: readonly {
    readonly url: string;
    readonly protocolBinding: string;
    readonly protocolVersion: string;
    readonly tenant?: string | undefined;
  }[];
  readonly capabilities: Readonly<Record<string, unknown>>;
  readonly defaultInputModes: readonly string[];
  readonly defaultOutputModes: readonly string[];
  readonly skills: readonly {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly tags: readonly string[];
    readonly [field: string]: unknown;
  }[];
  readonly signatures?: readonly {
    readonly protected: string;
    readonly signature: string;
    readonly header?: Readonly<Record<string, unknown>> | undefined;
  }[] | undefined;
  readonly [field: string]: unknown;
}
