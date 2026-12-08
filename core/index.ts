/**
 * Public surface of the ShopSherpa scoring core.
 *
 * Rule for this folder: nothing in core/ may import from app/, lib/,
 * components/, next, or any network/LLM SDK. `npm test` checks this.
 */

export {
  verify,
  VerifyInputError,
  DEFAULT_PAGE_HINTS,
  type Verdict,
  type VerifyInput,
  type VerifyResult,
} from './verify.js';
export {
  decide,
  templateText,
  type DecisionRecord,
  type DecisionRule,
  type EvidenceId,
  type EvidenceItem,
} from './evidence.js';
export {
  collectEvidence,
  collectUrlEvidence,
  evidenceToSignals,
  parseUrl,
  signalVisualRisk,
  signalDomainAge,
  domainAgeDays,
  DOMAIN_AGE_NEW_DAYS,
  DOMAIN_AGE_YOUNG_DAYS,
  type DomainAge,
  type PageHints,
  type ParsedUrl,
} from './signals.js';
export { lookupMerchant, VERIFIED_MERCHANTS, type MerchantEntry } from './merchants.js';
export { lookupThreatFeed, type ThreatCategory, type ThreatHit } from './threat-feed.js';
export * from './types.js';
export { parseRdapRegistration } from './rdap.js';
export {
  observationsToInput,
  quoteAppears,
  PAYMENT_PROCESSOR_DOMAINS,
  type PageObservations,
  type PageContext,
  type PageInput,
  type PageType,
  type PaymentMethod,
  type ReviewFlag,
} from './page-observations.js';
export {
  findOriginalListing,
  dropshipEvidence,
  currencySymbol,
  titleOverlap,
  WHOLESALE_MARKETPLACES,
  DROPSHIP_MARKUP_THRESHOLD,
  type ImageMatch,
  type StoreProduct,
  type OriginalListing,
} from './original-listing.js';
