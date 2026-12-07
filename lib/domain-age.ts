/**
 * Domain registration date via RDAP, with a timeout and an in-memory cache.
 *
 * rdap.org redirects to the right registry's RDAP server (Verisign for .com,
 * etc.). Any failure returns null: the scoring core treats unknown age as
 * no evidence, never as "old".
 *
 * The cache is per server instance. Good enough for v1; move it to Upstash
 * if hit rates matter.
 */

import { parseRdapRegistration } from '@/core/rdap.js';
import type { DomainAge } from '@/core/signals.js';

const RDAP_BASE    = process.env.RDAP_BASE_URL ?? 'https://rdap.org/domain/';
const TIMEOUT_MS   = 3_000;
const TTL_OK_MS    = 24 * 60 * 60 * 1000;
const TTL_MISS_MS  = 10 * 60 * 1000;
const MAX_ENTRIES  = 5_000;

type Entry = { value: DomainAge | null; expires: number };
const cache = new Map<string, Entry>();

const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/;

export type DomainAgeLookup =
  | { status: 'found'; age: DomainAge }
  | { status: 'unavailable' };

export async function lookupDomainAge(registrableDomain: string): Promise<DomainAgeLookup> {
  const domain = registrableDomain.toLowerCase();
  if (!DOMAIN_RE.test(domain)) return { status: 'unavailable' };

  const hit = cache.get(domain);
  if (hit && hit.expires > Date.now()) {
    return hit.value ? { status: 'found', age: hit.value } : { status: 'unavailable' };
  }

  let value: DomainAge | null = null;
  try {
    const res = await fetch(RDAP_BASE + encodeURIComponent(domain), {
      headers: { accept: 'application/rdap+json, application/json' },
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
    if (res.ok) value = parseRdapRegistration(await res.json());
  } catch {
    value = null;
  }

  if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(domain, { value, expires: Date.now() + (value ? TTL_OK_MS : TTL_MISS_MS) });

  return value ? { status: 'found', age: value } : { status: 'unavailable' };
}
