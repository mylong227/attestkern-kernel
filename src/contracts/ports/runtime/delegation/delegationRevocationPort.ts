
/** 委托吊销表（tokenId → 是否吊销）。 */
export interface DelegationRevocationPort {
  isRevoked(tokenId: string): boolean;
}
