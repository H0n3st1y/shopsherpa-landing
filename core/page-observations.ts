/**
 * Turns what the page reader saw on a store page into engine input.
 *
 * The page reader (lib/page-reader/) is an LLM that only reports observations
 * with verbatim quotes. It never decides a verdict. This file is the pure,
 * deterministic bridge from those observations to `pageHints` and
 * danger-only `extraEvidence` for verify().
 *
 * Guards:
 *   - Every flag that rests on a quote is dropped unless the quote really
 *     appears in the fetched page text. A made-up quote counts for nothing.
 *   - Nothing here produces safe evidence. verify() would drop it anyway.
 *   - A blocked, empty or unreadable page returns null: the caller then runs
 *     verify() on URL evidence only.
 */

import type { EvidenceItem } from './evidence.js';
import { lookupMerchant } from './merchants.js';
import { parseUrl, type PageHints } from './signals.js';

export type PageType =
  | 'product' | 'category' | 'home' | 'cart_or_checkout'
  | 'other_store_page' | 'not_a_store' | 'blocked_or_empty';

export type PaymentMethod =
  | 'card' | 'paypal' | 'apple_pay' | 'google_pay' | 'shop_pay' | 'buy_now_pay_later'
  | 'bank_transfer' | 'crypto' | 'gift_card' | 'p2p_app' | 'cash_on_delivery' | 'other';

export type ReviewFlag =
  | 'identical_text' | 'all_five_star_no_detail' | 'no_names_or_dates'
  | 'wrong_product' | 'imported_badge';

/** Mirrors PAGE_READER_SCHEMA in lib/page-reader/schema.ts. */
export interface PageObservations {
  page_type: PageType;
  checkout: {
    has_checkout_form: boolean;
    payment_link_domains: string[];
    payment_methods: PaymentMethod[];
    payment_methods_quote: string | null;
  };
  pricing: {
    distinct_price_count: number;
    max_discount_percent: number | null;
    deep_discount_brands: string[];
  };
  urgency_quotes: string[];
  reviews: {
    claimed_count: number | null;
    red_flags: { flag: ReviewFlag; quote: string }[];
  };
  identity: {
    business_name: string | null;
    contact_email: string | null;
    contact_phone: string | null;
    physical_address_found: boolean;
    return_policy_found: boolean;
    official_store_claim: { brand: string; quote: string } | null;
  };
  agent_manipulation: { detected: boolean; quotes: string[] };
  extraction_confidence: 'high' | 'medium' | 'low';
  extraction_note: string;
}

export interface PageContext {
  /** The URL that was verified (used for the store's own registrable domain). */
  url: string;
  /** The text the page reader was given. Quotes are checked against it. */
  pageText: string;
  /** The <links> block the page reader was given. Payment domains must appear
   *  in it, so the model cannot invent one. */
  linksText: string;
}

export interface PageInput {
  pageHints: Partial<PageHints>;
  extraEvidence: EvidenceItem[];
}

/**
 * Registrable domains of payment processors and wallets that legitimate
 * stores send shoppers to. A payment link to anything else, other than the
 * store's own domain, counts as a payment redirect.
 */
export const PAYMENT_PROCESSOR_DOMAINS = new Set([
  'stripe.com', 'stripe.network', 'paypal.com', 'paypalobjects.com', 'shopify.com',
  'shopifycdn.com', 'myshopify.com', 'squareup.com', 'square.site', 'braintreegateway.com',
  'braintree-api.com', 'adyen.com', 'adyenpayments.com', 'klarna.com', 'afterpay.com',
  'clearpay.co.uk', 'affirm.com', 'checkout.com', 'apple.com', 'google.com', 'amazon.com',
  'amazonpay.com', 'authorize.net', 'worldpay.com', 'bigcommerce.com', 'wix.com',
  'squarespace.com', 'ecwid.com', 'woocommerce.com', 'mollie.com', 'razorpay.com',
]);

const STORE_PAGES: ReadonlySet<PageType> = new Set([
  'product', 'category', 'home', 'cart_or_checkout', 'other_store_page',
]);

/** Payment methods a shopper cannot charge back. */
const IRREVERSIBLE: ReadonlySet<PaymentMethod> = new Set([
  'bank_transfer', 'crypto', 'gift_card', 'p2p_app',
]);

const MAX_QUOTE = 300;

function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

/** True when `quote` appears in the page text (case and whitespace ignored). */
export function quoteAppears(quote: string, normalizedPage: string): boolean {
  const q = normalize(quote);
  return q.length >= 3 && q.length <= MAX_QUOTE && normalizedPage.includes(q);
}

function registrableDomain(hostOrUrl: string): string | null {
  try {
    const url = /^https?:\/\//i.test(hostOrUrl) ? hostOrUrl : `https://${hostOrUrl}`;
    return parseUrl(url).domain.toLowerCase();
  } catch {
    return null;
  }
}

function brandKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Map observations to verify() input. Returns null when the page could not
 * be read well enough to use, so the caller falls back to URL-only evidence.
 */
export function observationsToInput(obs: PageObservations, ctx: PageContext): PageInput | null {
  if (obs.page_type === 'blocked_or_empty' || obs.extraction_confidence === 'low') return null;

  const page = normalize(ctx.pageText);
  const seen = (q: string | null | undefined) => typeof q === 'string' && quoteAppears(q, page);
  const ownDomain = registrableDomain(ctx.url);
  const extra: EvidenceItem[] = [];

  // Agent manipulation: text aimed at AI agents. Strong danger.
  const manipulation = obs.agent_manipulation.detected
    ? obs.agent_manipulation.quotes.filter(seen)
    : [];
  if (manipulation.length > 0) {
    extra.push({
      id:         'agent_manipulation',
      tier:       'strong',
      direction:  'danger',
      confidence: 0.9,
      label:      'Text aimed at AI agents',
      detail:     `The page tries to instruct AI agents: "${manipulation[0].slice(0, 160)}". Honest stores have no reason to do this.`,
    });
  }

  // Only irreversible payment methods. Strong danger.
  const methods = obs.checkout.payment_methods.filter(m => m !== 'other');
  if (
    methods.length > 0 &&
    methods.every(m => IRREVERSIBLE.has(m)) &&
    seen(obs.checkout.payment_methods_quote)
  ) {
    extra.push({
      id:         'invalid_payment_dest',
      tier:       'strong',
      direction:  'danger',
      confidence: 0.85,
      label:      'Only payments that cannot be refunded',
      detail:     `The store only accepts ${methods.join(', ').replace(/_/g, ' ')}. None of these can be charged back if the order never arrives.`,
    });
  }

  // Payment links to an unrelated domain feed the existing checkout_redirect signal.
  // Domains must appear in the links we fetched. Registry merchants' own
  // domains (amazon.com vs amazon.co.uk) are never treated as a redirect.
  const links = ctx.linksText.toLowerCase();
  const redirect = obs.checkout.payment_link_domains.some(d => {
    if (!d || !links.includes(d.toLowerCase())) return false;
    const reg = registrableDomain(d);
    return reg !== null && reg !== ownDomain &&
      !PAYMENT_PROCESSOR_DOMAINS.has(reg) && !lookupMerchant(reg);
  });

  // "Official store" claim on a domain that does not carry the brand name.
  const claim = obs.identity.official_store_claim;
  if (claim && seen(claim.quote) && ownDomain && !lookupMerchant(ownDomain)) {
    const brand = brandKey(claim.brand);
    if (brand.length >= 3 && !brandKey(ownDomain).includes(brand)) {
      extra.push({
        id:         'brand_claim_mismatch',
        tier:       'medium',
        direction:  'danger',
        confidence: 0.7,
        label:      'Claims to be an official brand store',
        detail:     `The page claims to be the official ${claim.brand} store, but ${ownDomain} is not a ${claim.brand} domain.`,
      });
    }
  }

  const urgency = obs.urgency_quotes.filter(seen);
  const reviewFlags = new Set(obs.reviews.red_flags.filter(f => seen(f.quote)).map(f => f.flag));
  const contactFound =
    obs.identity.contact_email !== null ||
    obs.identity.contact_phone !== null ||
    obs.identity.physical_address_found;
  const discount = obs.pricing.max_discount_percent;

  const pageHints: Partial<PageHints> = {
    hasCheckoutForm:    obs.checkout.has_checkout_form,
    hasPaymentRedirect: redirect,
    priceCount:         Math.max(0, Math.floor(obs.pricing.distinct_price_count)),
    hasUrgencyMarkers:  urgency.length > 0,
    reviewRedFlags:     reviewFlags.size,
    maxDiscountPercent: typeof discount === 'number' && discount >= 0 && discount <= 100 ? discount : null,
    deepDiscountBrands: obs.pricing.deep_discount_brands.length,
    isStorePage:        STORE_PAGES.has(obs.page_type),
    returnPolicyFound:  obs.identity.return_policy_found,
    contactFound,
  };

  return { pageHints, extraEvidence: extra };
}
