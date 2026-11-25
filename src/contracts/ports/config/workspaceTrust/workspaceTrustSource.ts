import type { WORKSPACE_TRUST_SOURCES } from '../workspaceTrust.ts';

export type WorkspaceTrustSource = (typeof WORKSPACE_TRUST_SOURCES)[number];
