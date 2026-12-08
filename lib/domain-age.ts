/**
 * Domain registration date via RDAP, with a timeout and an in-memory cache.
 *
 * The registry's RDAP server is found through IANA's bootstrap file
 * (data.iana.org/rdap/dns.json, cached 24 h), so lookups go straight to the
 * registry (Verisign for .com, etc.) with no third-party redirector.
 * Any failure returns null: the scoring core treats unknown age as no
 * evidence, never as "old".
 *
 * The cache is per server instance. Good enough for v1; move it to Upstash
 * if hit rates matter.
 */

import { parseRdapRegistration } from '@/core/rdap.js';
import type { DomainAge } from '@/core/signals.js';

const BOOTSTRAP_URL = 'https://data.iana.org/rdap/dns.json';
const OVERRIDE_BASE = process.env.RDAP_BASE_URL; // e.g. https://rdap.org/ for testing
const UA = 'ShopSherpa-Verify/1 (+https://shopsherpa.org)';
const TIMEOUT_MS   = 3_000;
const TTL_OK_MS    = 24 * 60 * 60 * 1000;
const TTL_MISS_MS  = 10 * 60 * 1000;
const MAX_ENTRIES  = 5_000;

type Entry = { value: DomainAge | null; expires: number };
const cache = new Map<string, Entry>();

const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/;

let bootstrap: { map: Map<string, string>; expires: number } | null = null;

async function rdapBaseFor(domain: string): Promise<string | null> {
  if (OVERRIDE_BASE) return OVERRIDE_BASE.endsWith('/') ? OVERRIDE_BASE : OVERRIDE_BASE + '/';
  if (!bootstrap || bootstrap.expires < Date.now()) {
    const res = await fetch(BOOTSTRAP_URL, {
      headers: { accept: 'application/json', 'user-agent': UA },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`bootstrap HTTP ${res.status}`);
    const body = await res.json() as { services?: [string[], string[]][] };
    const map = new Map<string, string>();
    for (const [tlds, urls] of body.services ?? []) {
      const url = urls.find(u => u.startsWith('https://')) ?? urls[0];
      if (url) for (const tld of tlds) map.set(tld.toLowerCase(), url.endsWith('/') ? url : url + '/');
    }
    bootstrap = { map, expires: Date.now() + TTL_OK_MS };
  }
  const labels = domain.split('.');
  // Longest matching suffix first (e.g. "co.uk" before "uk").
  for (let i = 0; i < labels.length; i++) {
    const base = bootstrap.map.get(labels.slice(i).join('.'));
    if (base) return base;
  }
  return null;
}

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
    const base = await rdapBaseFor(domain);
    if (!base) throw new Error('no RDAP server for TLD');
    const res = await fetch(`${base}domain/${encodeURIComponent(domain)}`, {
      headers: { accept: 'application/rdap+json, application/json', 'user-agent': UA },
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`RDAP HTTP ${res.status}`);
    value = parseRdapRegistration(await res.json());
    if (!value) throw new Error('no registration event');
  } catch (err) {
    console.warn(`[domain-age] ${domain}: ${err instanceof Error ? err.message : String(err)}`);
    value = null;
  }

  if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(domain, { value, expires: Date.now() + (value ? TTL_OK_MS : TTL_MISS_MS) });

  return value ? { status: 'found', age: value } : { status: 'unavailable' };
}
