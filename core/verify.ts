/**
 * verify(): the single entry point into the ShopSherpa scoring engine.
 *
 * Pure and deterministic. No Next.js, no network, no LLM, no env vars.
 * Any transport (the extension routes today, the Verify API and MCP server
 * next) should call this and only this.
 *
 * Fail-closed rules enforced here:
 *   - Only http(s) URLs are accepted. Anything else throws VerifyInputError.
 *   - Callers can add evidence (e.g. a visual-model result) but can never add
 *     safe evidence. Safe evidence is only ever derived server-side from the
 *     URL and the merchant registry.
 *   - `verdict` is 'trusted' only when strong safe evidence exists. A site
 *     with no risk signals is 'unverified', not 'trusted'. `band` keeps the
 *     extension's legacy meaning so the live UI does not change.
 */

import { BAND_META, type Band, type Signal } from './types.js';
import {
  decide,
  templateText,
  type DecisionRecord,
  type DecisionRule,
  type EvidenceItem,
} from './evidence.js';
import {
  collectEvidence,
  collectUrlEvidence,
  evidenceToSignals,
  parseUrl,
  signalDomainAge,
  domainAgeDays,
  type DomainAge,
  type PageHints,
  type ParsedUrl,
} from './signals.js';

export const DEFAULT_PAGE_HINTS: PageHints = {
  hasCheckoutForm:    false,
  hasPaymentRedirect: false,
  reviewWidgetCount:  0,
  priceCount:         0,
  hasUrgencyMarkers:  false,
  brandMentions:      [],
};

/**
 * Agent-facing verdict.
 *   trusted     strong safe evidence (registry or established brand) and no strong danger
 *   unverified  nothing proves the store is real; nothing proves it is fake
 *   caution     weak or single medium risk evidence
 *   danger      strong danger, or two medium danger signals agree
 */
export type Verdict = 'trusted' | 'unverified' | 'caution' | 'danger';

export class VerifyInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VerifyInputError';
  }
}

export interface VerifyInput {
  url: string;
  /** Page hints from a client. Untrusted: they can raise risk, and only unlock
   *  `allowed_checkout_domain` on registry merchants. Omit when unknown: then
   *  only URL-derived evidence is used. */
  pageHints?: Partial<PageHints>;
  /** Extra evidence from other detectors (e.g. visual model) or carried over
   *  from an earlier scan. Safe-direction items and duplicate ids are dropped. */
  extraEvidence?: EvidenceItem[];
  /** Registration date for the URL's registrable domain, looked up by the
   *  server (never taken from an API caller). null/undefined = unknown. */
  domainAge?: DomainAge | null;
  /** Clock for age math. Defaults to now; tests pass a fixed date. */
  now?: Date;
}

export interface VerifyResult {
  url: ParsedUrl;
  /** Hostname without a leading "www.". */
  domain: string;
  verdict: Verdict;
  band: Band;
  bandLabel: string;
  color: string;
  score: number;
  rule: DecisionRule;
  explanation: string;
  headline: string;
  sub: string;
  evidence: EvidenceItem[];
  /** Legacy six-slot view for the browser extension. */
  signals: Signal[];
  decision: DecisionRecord;
  /** Domain age in days, or null when unknown. */
  domainAgeDays: number | null;
}

export function verify(input: VerifyInput): VerifyResult {
  let parsed: ParsedUrl;
  try {
    const proto = new URL(input.url).protocol;
    if (proto !== 'http:' && proto !== 'https:') {
      throw new VerifyInputError(`unsupported protocol ${proto}`);
    }
    parsed = parseUrl(input.url);
  } catch (err) {
    if (err instanceof VerifyInputError) throw err;
    throw new VerifyInputError('invalid url');
  }

  // No hints means "unknown", not "absent": derive URL evidence only.
  const now = input.now ?? new Date();
  const derived = input.pageHints
    ? collectEvidence(parsed, { ...DEFAULT_PAGE_HINTS, ...input.pageHints })
    : collectUrlEvidence(parsed);
  const ageItem = signalDomainAge(parsed, input.domainAge, now);
  if (ageItem) derived.push(ageItem);
  const seen = new Set<string>(derived.map(e => e.id));
  const extra = (input.extraEvidence ?? []).filter(e => {
    if (e.direction !== 'danger' || seen.has(e.id)) return false;
    seen.add(e.id);
    return true;
  });

  const evidence = [...derived, ...extra];
  const decision = decide(evidence);
  const { headline, sub } = templateText(decision);
  const { label: bandLabel, color } = BAND_META[decision.band];

  return {
    url:         parsed,
    domain:      parsed.hostname.replace(/^www\./, ''),
    verdict:     verdictFor(decision, evidence),
    band:        decision.band,
    bandLabel,
    color,
    score:       decision.score,
    rule:        decision.rule,
    explanation: decision.explanation,
    headline,
    sub,
    evidence,
    signals:     evidenceToSignals(evidence),
    decision,
    domainAgeDays: input.domainAge ? domainAgeDays(input.domainAge, now) : null,
  };
}

function verdictFor(decision: DecisionRecord, evidence: EvidenceItem[]): Verdict {
  if (decision.band === 'danger') return 'danger';
  if (decision.band === 'caution') return 'caution';
  const hasStrongSafe = evidence.some(e => e.tier === 'strong' && e.direction === 'safe');
  return hasStrongSafe ? 'trusted' : 'unverified';
}
