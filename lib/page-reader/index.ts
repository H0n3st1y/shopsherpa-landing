/**
 * Page reader: fetch a store page, have Claude report what is on it, and map
 * that to verify() input. The model never decides a verdict.
 *
 * Fails closed. Any fetch error, timeout, refusal, cut-off answer or invalid
 * JSON returns { status: 'failed' } and the caller runs verify() on URL
 * evidence only. A page that could not be read never makes a store look safer.
 *
 * Off unless PAGE_READER_ENABLED=1 and ANTHROPIC_API_KEY is set. The
 * dropship lookup (lib/original-listing.ts) has its own switch.
 */

import Anthropic from '@anthropic-ai/sdk';
import { observationsToInput, type PageInput } from '@/core/index.js';
import { fetchPage, PageFetchError, type FetchedPage } from './fetch';
import { PAGE_READER_SYSTEM } from './prompt';
import { PAGE_READER_SCHEMA, PageObservationsZ } from './schema';
import { lookupOriginalListing, originalListingEnabled, type OriginalListingResult } from '@/lib/original-listing';

const MODEL = process.env.PAGE_READER_MODEL || 'claude-haiku-5-5';
const LLM_TIMEOUT_MS = 8_000;

export type PageReadResult =
  | { status: 'used'; input: PageInput; pageType: string }
  | { status: 'failed'; reason: string }
  | { status: 'off' };

let client: Anthropic | null = null;
function getClient(): Anthropic {
  client ??= new Anthropic({ timeout: LLM_TIMEOUT_MS, maxRetries: 1 });
  return client;
}

export function pageReaderEnabled(): boolean {
  return process.env.PAGE_READER_ENABLED === '1' && Boolean(process.env.ANTHROPIC_API_KEY);
}

function userMessage(page: FetchedPage): string {
  // Strip anything that could close our wrapper tags early.
  const clean = (s: string) => s.replace(/<\/?(page|links|request_url|final_url)>/gi, '');
  return [
    `<request_url>${clean(page.requestUrl)}</request_url>`,
    `<final_url>${clean(page.finalUrl)}</final_url>`,
    `<links>\n${clean(page.links.join('\n'))}\n</links>`,
    `<page>\n${clean(page.text)}\n</page>`,
  ].join('\n');
}

export interface PageInspection {
  page: PageReadResult;
  original: OriginalListingResult;
}

/**
 * Fetch the page once, then run the AI page reader and the dropship lookup
 * in parallel. Either can be switched off on its own.
 */
export async function inspectPage(url: string, opts: { skipOriginal?: boolean } = {}): Promise<PageInspection> {
  const wantReader = pageReaderEnabled();
  const wantOriginal = originalListingEnabled() && !opts.skipOriginal;
  const off = { status: 'off' } as const;
  if (!wantReader && !wantOriginal) return { page: off, original: off };

  let page: FetchedPage;
  try {
    page = await fetchPage(url);
  } catch (err) {
    const reason = err instanceof PageFetchError ? `fetch_${err.code}` : 'fetch_network';
    return {
      page: wantReader ? { status: 'failed', reason } : off,
      original: wantOriginal ? { status: 'failed', reason } : off,
    };
  }

  const [read, original] = await Promise.all([
    wantReader ? readFetchedPage(page, url) : Promise.resolve(off),
    wantOriginal ? lookupOriginalListing(page.product) : Promise.resolve(off),
  ]);
  return { page: read, original };
}

/** AI page reader only (fetches the page itself). */
export async function readPage(url: string): Promise<PageReadResult> {
  return (await inspectPage(url, { skipOriginal: true })).page;
}

async function readFetchedPage(page: FetchedPage, url: string): Promise<PageReadResult> {
  if (page.text.trim().length < 40) return { status: 'failed', reason: 'empty_page' };

  try {
    const res = await getClient().messages.create({
      model: MODEL,
      max_tokens: 4000, // room for adaptive thinking plus the JSON
      system: PAGE_READER_SYSTEM,
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: PAGE_READER_SCHEMA },
      },
      messages: [{ role: 'user', content: userMessage(page) }],
    });

    if (res.stop_reason !== 'end_turn') return { status: 'failed', reason: `llm_${res.stop_reason}` };
    const text = res.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map(b => b.text)
      .join('');
    const parsed = PageObservationsZ.safeParse(JSON.parse(text));
    if (!parsed.success) return { status: 'failed', reason: 'llm_bad_output' };

    const input = observationsToInput(parsed.data, {
      url,
      pageText: page.text,
      linksText: page.links.join('\n'),
    });
    if (!input) return { status: 'failed', reason: 'unreadable_page' };
    return { status: 'used', input, pageType: parsed.data.page_type };
  } catch (err) {
    if (err instanceof Anthropic.APIConnectionTimeoutError) return { status: 'failed', reason: 'llm_timeout' };
    if (err instanceof Anthropic.RateLimitError) return { status: 'failed', reason: 'llm_rate_limited' };
    if (err instanceof Anthropic.APIError) return { status: 'failed', reason: 'llm_api_error' };
    return { status: 'failed', reason: 'llm_bad_output' };
  }
}
