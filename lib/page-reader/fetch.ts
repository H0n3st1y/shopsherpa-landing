/**
 * Fetch a store page for the page reader, safely.
 *
 * Strangers send us URLs, so this is a server-side request forgery surface.
 * Every connection, including each redirect hop, resolves DNS through
 * `safeLookup`, which refuses private, loopback, link-local, metadata and
 * other non-public addresses. Doing the check inside the socket's own lookup
 * (not before it) closes the DNS-rebinding gap.
 *
 * Limits: http(s) only, ports 80 and 443, 3 redirects, 5 s total, 2 MB body,
 * no cookies, no credentials.
 */

import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import type { LookupFunction } from 'node:net';
import { Parser } from 'htmlparser2';

const UA = 'ShopSherpa-Verify/1 (+https://shopsherpa.org)';
const TOTAL_TIMEOUT_MS = 5_000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const MAX_TEXT_CHARS = 40_000;
const MAX_LINKS = 60;

/** Main product on the page, from JSON-LD or Open Graph / product meta tags. */
export interface PageProduct {
  name: string | null;
  imageUrl: string | null;
  price: number | null;
  /** ISO 4217 code when the page gives one, e.g. "USD". */
  currency: string | null;
}

export interface FetchedPage {
  requestUrl: string;
  finalUrl: string;
  /** null when the page names no single product (home or category pages). */
  product: PageProduct | null;
  /** Visible text plus alt/title/aria-label text and hidden text, capped. */
  text: string;
  /** "kind | domain | url" lines for forms, iframes and payment-looking links. */
  links: string[];
}

export class PageFetchError extends Error {
  constructor(public code: 'blocked_address' | 'bad_url' | 'http_error' | 'not_html' | 'too_large' | 'timeout' | 'network') {
    super(code);
    this.name = 'PageFetchError';
  }
}

// ---------------------------------------------------------------------------
// Address filtering
// ---------------------------------------------------------------------------

const BLOCKED_V4: [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];

function v4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
}

function isBlockedV4(ip: string): boolean {
  const n = v4ToInt(ip);
  return BLOCKED_V4.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) === (v4ToInt(base) & mask);
  });
}

/** Exported for tests. */
export function isPublicAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return !isBlockedV4(ip);
  if (!net.isIPv6(ip)) return false;
  const lower = ip.toLowerCase();
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return !isBlockedV4(mapped[1]);
  if (lower === '::' || lower === '::1') return false;
  const first = parseInt(lower.split(':')[0] || '0', 16);
  if ((first & 0xfe00) === 0xfc00) return false;   // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return false;   // fe80::/10 link local
  if ((first & 0xff00) === 0xff00) return false;   // ff00::/8 multicast
  if (lower.startsWith('64:ff9b:') || lower.startsWith('2001:db8:')) return false;
  return true;
}

const safeLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '', 0);
    const list = addresses as dns.LookupAddress[];
    const bad = list.find(a => !isPublicAddress(a.address));
    if (bad || list.length === 0) {
      return callback(new PageFetchError('blocked_address'), '', 0);
    }
    if ((options as dns.LookupOptions).all) return (callback as any)(null, list);
    callback(null, list[0].address, list[0].family);
  });
};

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

interface RawResponse { status: number; location?: string; contentType: string; body: string }

function requestOnce(url: URL, deadline: number): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return reject(new PageFetchError('timeout'));

    const req = lib.request(url, {
      method: 'GET',
      lookup: safeLookup,
      timeout: remaining,
      headers: {
        'user-agent': UA,
        accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
        'accept-language': 'en-US,en;q=0.8',
      },
    }, res => {
      const status = res.statusCode ?? 0;
      const contentType = String(res.headers['content-type'] ?? '');
      if (status >= 300 && status < 400) {
        res.resume();
        return resolve({ status, location: res.headers.location, contentType, body: '' });
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_BYTES) {
          req.destroy(new PageFetchError('too_large'));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => resolve({ status, contentType, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new PageFetchError('timeout')));
    req.on('error', err => reject(err instanceof PageFetchError ? err
      : (err as { cause?: unknown }).cause instanceof PageFetchError ? (err as { cause: PageFetchError }).cause
      : new PageFetchError('network')));
    req.end();
  });
}

function checkUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new PageFetchError('bad_url'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new PageFetchError('bad_url');
  if (url.username || url.password) throw new PageFetchError('bad_url');
  if (url.port && url.port !== '80' && url.port !== '443') throw new PageFetchError('bad_url');
  if (net.isIP(url.hostname.replace(/^\[|\]$/g, '')) && !isPublicAddress(url.hostname.replace(/^\[|\]$/g, ''))) {
    throw new PageFetchError('blocked_address');
  }
  return url;
}

export async function fetchPage(rawUrl: string): Promise<FetchedPage> {
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  let url = checkUrl(rawUrl);
  for (let hop = 0; ; hop++) {
    const res = await requestOnce(url, deadline);
    if (res.status >= 300 && res.status < 400 && res.location) {
      if (hop >= MAX_REDIRECTS) throw new PageFetchError('http_error');
      url = checkUrl(new URL(res.location, url).toString());
      continue;
    }
    if (res.status < 200 || res.status >= 300) throw new PageFetchError('http_error');
    if (!/html|xml/i.test(res.contentType)) throw new PageFetchError('not_html');
    const { text, links, product } = extractPage(res.body, url);
    return { requestUrl: rawUrl, finalUrl: url.toString(), product, text, links };
  }
}

// ---------------------------------------------------------------------------
// HTML to text and links
// ---------------------------------------------------------------------------

const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'template', 'head']);
const BLOCK_TAGS = new Set(['p', 'div', 'br', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article', 'header', 'footer', 'form', 'button', 'label', 'td', 'th']);
const PAYMENT_HINT = /pay|checkout|cart|order|billing|purchase|buy/i;

/** Exported for tests. */
export function extractPage(html: string, base: URL): { text: string; links: string[]; product: PageProduct | null } {
  const parts: string[] = [];
  const meta: Record<string, string> = {};
  const ldBlocks: string[] = [];
  let ldBuf: string | null = null;
  const links = new Set<string>();
  let skipDepth = 0;
  let title = '';
  let inTitle = false;
  let anchorHref: string | null = null;
  let anchorText = '';

  const addLink = (kind: string, raw: string | undefined) => {
    if (!raw || links.size >= MAX_LINKS) return;
    try {
      const u = new URL(raw, base);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
      links.add(`${kind} | ${u.hostname.toLowerCase()} | ${u.toString().slice(0, 300)}`);
    } catch { /* ignore bad URLs */ }
  };

  const parser = new Parser({
    onopentag(name, attrs) {
      if (name === 'title') inTitle = true;
      if (name === 'meta') {
        const key = (attrs.property || attrs.name || attrs.itemprop || '').toLowerCase();
        if (key && attrs.content && !(key in meta)) meta[key] = attrs.content.trim();
      }
      if (name === 'script' && (attrs.type || '').toLowerCase() === 'application/ld+json') ldBuf = '';
      if (SKIP_TAGS.has(name)) { skipDepth++; return; }
      if (skipDepth > 0) return;
      if (BLOCK_TAGS.has(name)) parts.push('\n');
      for (const a of ['alt', 'title', 'aria-label', 'placeholder']) {
        const v = attrs[a];
        if (v && v.trim()) parts.push(` ${v.trim()} `);
      }
      if (name === 'form') addLink('form_action', attrs.action || base.toString());
      if (name === 'iframe') addLink('iframe', attrs.src);
      if (name === 'a' && attrs.href) { anchorHref = attrs.href; anchorText = ''; }
      if ((name === 'button' || name === 'input') && attrs.formaction) addLink('form_action', attrs.formaction);
    },
    ontext(data) {
      if (inTitle) title += data;
      if (ldBuf !== null && ldBuf.length < 200_000) ldBuf += data;
      if (skipDepth > 0) return;
      parts.push(data);
      if (anchorHref !== null) anchorText += data;
    },
    onclosetag(name) {
      if (name === 'title') inTitle = false;
      if (name === 'script' && ldBuf !== null) { ldBlocks.push(ldBuf); ldBuf = null; }
      if (SKIP_TAGS.has(name)) { skipDepth = Math.max(0, skipDepth - 1); return; }
      if (name === 'a' && anchorHref !== null) {
        if (PAYMENT_HINT.test(anchorHref) || PAYMENT_HINT.test(anchorText)) addLink('payment', anchorHref);
        anchorHref = null;
      }
      if (BLOCK_TAGS.has(name)) parts.push('\n');
    },
  }, { decodeEntities: true, lowerCaseTags: true });
  parser.write(html);
  parser.end();

  const body = parts.join('')
    .replace(/[ \t\f\v ]+/g, ' ')
    .replace(/ *\n[\n ]*/g, '\n')
    .trim();
  const text = (title.trim() ? `Title: ${title.trim()}\n` : '') + body;
  return { text: text.slice(0, MAX_TEXT_CHARS), links: [...links], product: extractProduct(ldBlocks, meta, base) };
}

// ---------------------------------------------------------------------------
// Product (JSON-LD first, then meta tags)
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;

function asArray<T>(v: T | T[] | undefined | null): T[] {
  return v == null ? [] : Array.isArray(v) ? v : [v];
}

function findProducts(node: unknown, out: Json[], depth = 0): void {
  if (depth > 6 || node == null || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const n of node) findProducts(n, out, depth + 1); return; }
  const obj = node as Json;
  const types = asArray(obj['@type'] as string | string[]).map(t => String(t).toLowerCase());
  if (types.includes('product') || types.includes('productgroup')) out.push(obj);
  for (const key of ['@graph', 'mainEntity', 'itemListElement', 'item']) findProducts(obj[key], out, depth + 1);
}

function toNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = Number(v.replace(/[^0-9.]/g, ''));
    return v.trim() && Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

function absUrl(raw: unknown, base: URL): string | null {
  const s = typeof raw === 'string' ? raw
    : raw && typeof raw === 'object' && typeof (raw as Json).url === 'string' ? (raw as Json).url as string
    : null;
  if (!s) return null;
  try {
    const u = new URL(s, base);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch { return null; }
}

/** Exported for tests. */
export function extractProduct(ldBlocks: string[], meta: Record<string, string>, base: URL): PageProduct | null {
  const products: Json[] = [];
  for (const block of ldBlocks) {
    try { findProducts(JSON.parse(block), products); } catch { /* bad JSON-LD is common */ }
  }
  const p = products[0];
  if (p) {
    const offer = (asArray(p.offers as Json | Json[]).find(o => o && typeof o === 'object') ?? {}) as Json;
    const price = toNumber(offer.price) ?? toNumber(offer.lowPrice) ??
      toNumber((asArray(offer.priceSpecification as Json | Json[])[0] ?? {}).price);
    const currency = typeof offer.priceCurrency === 'string' ? offer.priceCurrency.toUpperCase() : null;
    return {
      name: typeof p.name === 'string' ? p.name.trim().slice(0, 200) : null,
      imageUrl: absUrl(asArray(p.image as unknown)[0], base),
      price,
      currency,
    };
  }

  // Meta fallback: only count it as a product page when a price is present.
  const price = toNumber(meta['product:price:amount'] ?? meta['og:price:amount']);
  if (price === null) return null;
  const currency = meta['product:price:currency'] ?? meta['og:price:currency'] ?? null;
  return {
    name: meta['og:title']?.slice(0, 200) ?? null,
    imageUrl: absUrl(meta['og:image'] ?? meta['twitter:image'], base),
    price,
    currency: currency ? currency.toUpperCase() : null,
  };
}
