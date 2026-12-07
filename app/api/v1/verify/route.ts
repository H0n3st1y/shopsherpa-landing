/**
 * GET  /api/v1/verify?url=https://store.example/product
 * POST /api/v1/verify   { "url": "https://store.example/product" }
 *
 * "Is this store real?" for AI shopping agents and developers.
 * Thin transport over core/verify.ts plus an RDAP domain-age lookup.
 * Docs: docs/verify-api.md
 *
 * v1 is URL-only on purpose: page hints from callers are not accepted,
 * because an API caller can claim anything about a page.
 */

export const runtime = 'nodejs';

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { verify, VerifyInputError, parseUrl } from '@/core/index.js';
import { lookupDomainAge } from '@/lib/domain-age';
import { rateLimitKeys, rateLimitRequest } from '@/lib/security/rate-limit';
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
  try {
    const keys = await rateLimitKeys(req, 'v1-verify');
    const limited = await rateLimitRequest(req, [
      { name: 'v1-verify:ip',      limit: 60,  windowSeconds: 10 * 60, keyParts: [keys.route, keys.ip] },
      { name: 'v1-verify:network', limit: 600, windowSeconds: 10 * 60, keyParts: [keys.route, keys.network] },
    ]);
    if (limited) {
      for (const [k, v] of Object.entries(CORS)) limited.headers.set(k, v);
      return limited;
    }
  } catch (err) {
    // Same policy as the other routes: rate limiter down means fail closed.
    safeLogError('v1 verify rate limit failed', err);
    return json({ error: 'unavailable', message: 'Try again shortly.' }, 503);
  }

  let domain: string;
  try {
    const proto = new URL(rawUrl).protocol;
    if (proto !== 'http:' && proto !== 'https:') throw new Error('protocol');
    domain = parseUrl(rawUrl).domain;
  } catch {
    return json({ error: 'invalid_url', message: 'url must be an absolute http(s) URL' }, 400);
  }

  const age = await lookupDomainAge(domain);

  let result;
  try {
    result = verify({ url: rawUrl, domainAge: age.status === 'found' ? age.age : null });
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
    score:    result.score,
    summary:  result.explanation,
    reasons:  result.evidence.map(({ id, tier, direction, confidence, label, detail }) =>
      ({ id, tier, direction, confidence, label, detail })),
    checks: {
      registry:   true,
      threatFeed: true,
      domainAge:  age.status === 'found'
        ? { status: 'found', registeredAt: age.age.createdAt, ageDays: result.domainAgeDays }
        : { status: 'unavailable' },
    },
    rule:       result.rule,
    checkedAt:  new Date().toISOString(),
    apiVersion: API_VERSION,
  }, 200);
}
