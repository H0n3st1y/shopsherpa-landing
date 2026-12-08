/**
 * Dropship detection: find the wholesale listing a store resells, and how
 * much it marks it up.
 *
 * Input is the store's own product (name, price, currency) plus reverse image
 * search matches gathered by lib/original-listing.ts. This file is pure: it
 * picks the best wholesale match and, when the match is solid and the markup
 * is 3x or more, emits a WEAK dropship_marker. Dropshipping is legal, so this
 * can never move a store to danger on its own. Its main output is the
 * listing itself, so an agent can choose to send the person there.
 */

import type { EvidenceItem } from './evidence.js';
import { parseUrl } from './signals.js';

/** One reverse image search hit, already normalised by the caller. */
export interface ImageMatch {
  title: string;
  link: string;
  /** Price as a number, or null when the hit shows none. */
  price: number | null;
  /** Currency symbol or code as the search shows it, e.g. "$" or "USD". */
  currency: string | null;
}

export interface StoreProduct {
  name: string | null;
  price: number | null;
  currency: string | null;
}

export interface OriginalListing {
  marketplace: string;
  url: string;
  title: string;
  price: number;
  currency: string;
  storePrice: number;
  /** storePrice / price, rounded to 1 decimal. */
  markup: number;
  /** high: the titles agree as well as the photo. medium: photo match only. */
  matchConfidence: 'high' | 'medium';
}

/** Wholesale and factory-direct marketplaces dropshippers source from. */
export const WHOLESALE_MARKETPLACES: Record<string, string> = {
  'aliexpress.com': 'AliExpress',
  'aliexpress.us': 'AliExpress',
  'alibaba.com': 'Alibaba',
  '1688.com': '1688',
  'temu.com': 'Temu',
  'dhgate.com': 'DHgate',
  'made-in-china.com': 'Made-in-China',
  'banggood.com': 'Banggood',
  'cjdropshipping.com': 'CJdropshipping',
};

export const DROPSHIP_MARKUP_THRESHOLD = 3;

const SYMBOL_FOR: Record<string, string> = {
  USD: '$', CAD: '$', AUD: '$', NZD: '$', EUR: '€', GBP: '£', JPY: '¥', CNY: '¥', INR: '₹',
};

/** Reduce a currency code or symbol to a symbol, so "USD" and "$" compare equal. */
export function currencySymbol(c: string | null | undefined): string | null {
  if (!c) return null;
  const t = c.trim().toUpperCase();
  if (SYMBOL_FOR[t]) return SYMBOL_FOR[t];
  const sym = c.trim().replace(/[A-Za-z\s.]/g, '');
  return sym || null;
}

const STOP = new Set(['the', 'and', 'for', 'with', 'new', 'hot', 'sale', 'free', 'shipping', '2025', '2026', 'pcs', 'set', 'of', 'in', 'a', 'to']);

function tokens(text: string): Set<string> {
  return new Set(
    text.toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length >= 3 && !STOP.has(t)),
  );
}

/** Share of the store title's words that also appear in the match title. */
export function titleOverlap(storeTitle: string, matchTitle: string): number {
  const a = tokens(storeTitle);
  if (a.size === 0) return 0;
  const b = tokens(matchTitle);
  let hit = 0;
  for (const t of a) if (b.has(t)) hit++;
  return hit / a.size;
}

function marketplaceOf(link: string): string | null {
  try {
    const domain = parseUrl(link).domain.toLowerCase();
    return WHOLESALE_MARKETPLACES[domain] ?? null;
  } catch {
    return null;
  }
}

/**
 * Pick the cheapest wholesale match priced in the store's currency.
 * Returns null when the store has no usable price or nothing matches.
 */
export function findOriginalListing(product: StoreProduct, matches: ImageMatch[]): OriginalListing | null {
  if (product.price === null || !(product.price > 0)) return null;
  const storeSym = currencySymbol(product.currency) ?? '$';

  let best: OriginalListing | null = null;
  for (const m of matches) {
    const marketplace = marketplaceOf(m.link);
    if (!marketplace || m.price === null || !(m.price > 0)) continue;
    if ((currencySymbol(m.currency) ?? '$') !== storeSym) continue;
    // A wholesale price above the store price is not the source.
    if (m.price > product.price) continue;

    const overlap = product.name ? titleOverlap(product.name, m.title) : 0;
    const candidate: OriginalListing = {
      marketplace,
      url: m.link,
      title: m.title.slice(0, 200),
      price: m.price,
      currency: storeSym,
      storePrice: product.price,
      markup: Math.round((product.price / m.price) * 10) / 10,
      matchConfidence: overlap >= 0.4 ? 'high' : 'medium',
    };
    const better =
      !best ||
      (candidate.matchConfidence === 'high' && best.matchConfidence !== 'high') ||
      (candidate.matchConfidence === best.matchConfidence && candidate.price < best.price);
    if (better) best = candidate;
  }
  return best;
}

/** Weak dropship evidence for a solid match with a big markup, else null. */
export function dropshipEvidence(listing: OriginalListing | null): EvidenceItem | null {
  if (!listing || listing.matchConfidence !== 'high') return null;
  if (listing.markup < DROPSHIP_MARKUP_THRESHOLD) return null;
  return {
    id:         'dropship_marker',
    tier:       'weak',
    direction:  'danger',
    confidence: 0.6,
    label:      `Resold from ${listing.marketplace} at ${listing.markup}x`,
    detail:     `The same product appears on ${listing.marketplace} for ${listing.currency}${listing.price.toFixed(2)}, versus ${listing.currency}${listing.storePrice.toFixed(2)} here. Expect the same item and similar shipping times.`,
  };
}
