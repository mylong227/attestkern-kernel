import type { SigstoreDsseEnvelope } from './sigstoreDsseEnvelope.ts';
import type { SigstoreTlogEntry } from './sigstoreTlogEntry.ts';

/** Sigstore bundle v0.3 的最小可验证形状。 */
export interface SigstoreBundleV03 {
  readonly mediaType: 'application/vnd.dev.sigstore.bundle.v0.3+json';
  readonly dsseEnvelope: SigstoreDsseEnvelope;
  readonly verificationMaterial: {
    readonly certificate?: string;
    readonly publicKey?: string;
    readonly tlogEntries?: readonly SigstoreTlogEntry[];
    readonly trustRootDigest?: string;
  };
}
