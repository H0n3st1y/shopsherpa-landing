/**
 * Reverse image search for the dropship detector, through SerpApi's
 * Google Lens engine (https://serpapi.com/google-lens-api).
 *
 * Off unless ORIGINAL_LISTING_ENABLED=1 and SERPAPI_API_KEY is set. Each
 * uncached lookup uses one SerpApi search credit. Results are cached per
 * image URL in memory for 24 hours (per server instance).
 *
 * Fails quietly: any error returns { status: 'failed' } and the verdict is
 * computed without it.
 */

import { findOriginalListing, type ImageMatch, type OriginalListing } from '../core/index.js';
import type { PageProduct } from './page-reader/fetch';

const ENDPOINT = 'https://serpapi.com/search.json';
const TIMEOUT_MS = 6_000;
const TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 2_000;

export type OriginalListingResult =
  | { status: 'found'; listing: OriginalListing }
  | { status: 'not_found' }
  | { status: 'no_product' }
  | { status: 'failed'; reason: string }
  | { status: 'off' };

const cache = new Map<string, { matches: ImageMatch[]; expires: number }>();

export function originalListingEnabled(): boolean {
  return process.env.ORIGINAL_LISTING_ENABLED === '1' && Boolean(process.env.SERPAPI_API_KEY);
}

interface LensMatch {
  title?: unknown;
  link?: unknown;
  price?: { extracted_value?: unknown; currency?: unknown } | null;
}

/** Exported for tests: SerpApi visual_matches to ImageMatch[]. */
export function normalizeLens(body: unknown): ImageMatch[] {
  const list = (body as { visual_matches?: LensMatch[] } | null)?.visual_matches;
  if (!Array.isArray(list)) return [];
  const out: ImageMatch[] = [];
  for (const m of list.slice(0, 60)) {
    if (typeof m?.title !== 'string' || typeof m?.link !== 'string') continue;
    const value = m.price?.extracted_value;
    out.push({
      title: m.title,
      link: m.link,
      price: typeof value === 'number' && Number.isFinite(value) ? value : null,
      currency: typeof m.price?.currency === 'string' ? m.price.currency : null,
    });
  }
  return out;
}

async function lensSearch(imageUrl: string): Promise<ImageMatch[]> {
  const hit = cache.get(imageUrl);
  if (hit && hit.expires > Date.now()) return hit.matches;

  const params = new URLSearchParams({
    engine: 'google_lens',
    type: 'visual_matches',
    url: imageUrl,
    country: 'us',
    hl: 'en',
    api_key: process.env.SERPAPI_API_KEY ?? '',
  });
  const res = await fetch(`${ENDPOINT}?${params}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`serpapi_http_${res.status}`);
  const body = await res.json();
  const status = (body as { search_metadata?: { status?: string } })?.search_metadata?.status;
  if (status && status !== 'Success') throw new Error('serpapi_error');

  const matches = normalizeLens(body);
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
  cache.set(imageUrl, { matches, expires: Date.now() + TTL_MS });
  return matches;
}

export async function lookupOriginalListing(product: PageProduct | null): Promise<OriginalListingResult> {
  if (!originalListingEnabled()) return { status: 'off' };
  if (!product || !product.imageUrl || product.price === null) return { status: 'no_product' };
  try {
    const matches = await lensSearch(product.imageUrl);
    const listing = findOriginalListing(product, matches);
    return listing ? { status: 'found', listing } : { status: 'not_found' };
  } catch (err) {
    const reason = err instanceof Error && err.message.startsWith('serpapi') ? err.message
      : err instanceof Error && err.name === 'TimeoutError' ? 'timeout'
      : 'network';
    return { status: 'failed', reason };
  }
}
