/**
 * GET  /api/v1/verify?url=https://store.example/product
 * POST /api/v1/verify   { "url": "https://store.example/product" }
 *
 * "Is this store real?" for AI shopping agents and developers.
 * Thin transport over core/verify.ts plus an RDAP domain-age lookup.
 * Docs: docs/verify-api.md
 *
 * Page hints from callers are not accepted, because an API caller can claim
 * anything about a page. When PAGE_READER_ENABLED=1 the server fetches the
 * page itself and lib/page-reader/ reports what is on it (fail closed).
 */

export const runtime = 'nodejs';

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { verify, VerifyInputError, parseUrl, lookupMerchant, dropshipEvidence } from '@/core/index.js';
import { lookupDomainAge } from '@/lib/domain-age';
import { inspectPage } from '@/lib/page-reader';
import { getClientIp, networkBucket } from '@/lib/security/ip';
import { apiRateLimit } from '@/lib/security/api-rate-limit';
import { safeLogError } from '@/lib/security/response';

const API_VERSION = '2026-12-07';

const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age':       '86400',
};

const Body = z.object({ url: z.string().min(1).max(2048) }).strict();

function json(body: unknown, status: number, extra: Record<string, string> = {}) {
  return NextResponse.json(body, {
    status,
    headers: { ...CORS, 'Cache-Control': 'no-store', ...extra },
  });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

export async function GET(req: NextRequest) {
  const url = req.nextUrl.searchParams.get('url');
  if (!url || url.length > 2048) {
    return json({ error: 'invalid_request', message: 'Pass ?url=https://...' }, 400);
  }
  return handle(req, url);
}

export async function POST(req: NextRequest) {
  let url: string;
  try {
    url = Body.parse(await req.json()).url;
  } catch {
    return json({ error: 'invalid_request', message: 'Body must be {"url": "https://..."}' }, 400);
  }
  return handle(req, url);
}

async function handle(req: NextRequest, rawUrl: string) {
  const ip = getClientIp(req);
  for (const [name, key, limit] of [
    ['v1-verify:ip', ip, 60],
    ['v1-verify:net', networkBucket(ip), 600],
  ] as const) {
    const r = await apiRateLimit(name, key, limit, 10 * 60);
    if (!r.allowed) {
      const retry = Math.max(1, Math.ceil((r.resetAt - Date.now()) / 1000));
      return json({ error: 'rate_limited', message: 'Too many requests. Try again later.' }, 429, {
        'Retry-After': String(retry),
        'X-RateLimit-Limit': String(limit),
      });
    }
  }

  let domain: string;
  try {
    const proto = new URL(rawUrl).protocol;
    if (proto !== 'http:' && proto !== 'https:') throw new Error('protocol');
    domain = parseUrl(rawUrl).domain;
  } catch {
    return json({ error: 'invalid_url', message: 'url must be an absolute http(s) URL' }, 400);
  }

  // Registry merchants are the sellers themselves: skip the paid image search.
  const [age, { page, original }] = await Promise.all([
    lookupDomainAge(domain),
    inspectPage(rawUrl, { skipOriginal: Boolean(lookupMerchant(domain)) }),
  ]);
  if (page.status === 'failed') console.warn('[page-reader]', domain, page.reason);
  if (original.status === 'failed') console.warn('[original-listing]', domain, original.reason);

  const listing = original.status === 'found' ? original.listing : null;
  const dropship = dropshipEvidence(listing);
  const pageInput = page.status === 'used' ? page.input : null;

  let result;
  try {
    result = verify({
      url: rawUrl,
      domainAge: age.status === 'found' ? age.age : null,
      ...(pageInput ? { pageHints: pageInput.pageHints } : {}),
      extraEvidence: [...(pageInput?.extraEvidence ?? []), ...(dropship ? [dropship] : [])],
    });
  } catch (err) {
    if (err instanceof VerifyInputError) {
      return json({ error: 'invalid_url', message: 'url must be an absolute http(s) URL' }, 400);
    }
    safeLogError('v1 verify failed', err);
    return json({ error: 'internal_error' }, 500);
  }

  return json({
    url:      rawUrl,
    domain:   result.url.domain,
    verdict:  result.verdict,
    // The legacy band scores a no-signal store ~89. For agents, "unverified"
    // must not look safe, so it is capped at 50.
    score:    result.verdict === 'unverified' ? Math.min(result.score, 50) : result.score,
    summary:  result.explanation,
    reasons:  result.evidence.map(({ id, tier, direction, confidence, label, detail }) =>
      ({ id, tier, direction, confidence, label, detail })),
    checks: {
      registry:   true,
      threatFeed: true,
      domainAge:  age.status === 'found'
        ? { status: 'found', registeredAt: age.age.createdAt, ageDays: result.domainAgeDays }
        : { status: 'unavailable' },
      pageRead: page.status === 'used'
        ? { status: 'used', pageType: page.pageType }
        : page.status === 'failed'
          ? { status: 'failed', reason: page.reason }
          : { status: 'off' },
      originalListing: original.status === 'failed'
        ? { status: 'failed', reason: original.reason }
        : { status: original.status },
    },
    // The wholesale listing this store appears to resell, if found. An agent
    // can offer it to the person; ShopSherpa never redirects on its own.
    originalListing: listing,
    rule:       result.rule,
    checkedAt:  new Date().toISOString(),
    apiVersion: API_VERSION,
  }, 200);
}
