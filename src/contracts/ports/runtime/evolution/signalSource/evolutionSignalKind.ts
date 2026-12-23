export const EVOLUTION_SIGNAL_KINDS = ['failure', 'success'] as const;

export type EvolutionSignalKind = (typeof EVOLUTION_SIGNAL_KINDS)[number];
