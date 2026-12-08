import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseUrl, verify, VerifyInputError, type EvidenceItem } from './index.js';

describe('verify()', () => {
  it('trusts a registry merchant', () => {
    const r = verify({ url: 'https://www.amazon.com/dp/B000' });
    expect(r.verdict).toBe('trusted');
    expect(r.band).toBe('safe');
    expect(r.evidence.some(e => e.id === 'verified_merchant')).toBe(true);
  });

  it('flags a brand-impersonation domain as danger', () => {
    const r = verify({ url: 'https://paypal-secure.top/login' });
    expect(r.verdict).toBe('danger');
    expect(r.rule).toBe('strong_danger');
  });

  it('flags a known threat-feed host as danger', () => {
    const r = verify({ url: 'https://amazon-clone-black-iota.vercel.app/' });
    expect(r.verdict).toBe('danger');
    expect(r.evidence.some(e => e.id === 'malicious_feed_hit')).toBe(true);
  });

  it('calls an unknown store with no risk signals unverified, not trusted', () => {
    const noHints = verify({ url: 'https://some-new-store-8812.com/' });
    expect(noHints.verdict).toBe('unverified');
    const withCheckout = verify({
      url: 'https://some-new-store-8812.com/',
      pageHints: { hasCheckoutForm: true, reviewWidgetCount: 1 },
    });
    expect(withCheckout.verdict).toBe('unverified');
    // Legacy band is unchanged for the live extension.
    expect(withCheckout.band).toBe('safe');
  });

  it('does not flag a page just because it has no checkout form', () => {
    // Homepages and category pages never have a checkout form.
    const r = verify({ url: 'https://some-new-store-8812.com/', pageHints: {} });
    expect(r.verdict).toBe('unverified');
    expect(r.evidence.some(e => e.id === 'thin_policies')).toBe(false);
  });

  it('flags a store page with no policy and no contact details as thin', () => {
    const r = verify({
      url: 'https://some-new-store-8812.com/',
      pageHints: { isStorePage: true, returnPolicyFound: false, contactFound: false },
    });
    expect(r.verdict).toBe('caution');
    expect(r.evidence.some(e => e.id === 'thin_policies')).toBe(true);
  });

  it('ignores review widget counts and large price counts on their own', () => {
    const r = verify({
      url: 'https://some-new-store-8812.com/',
      pageHints: { reviewWidgetCount: 5, priceCount: 40, hasCheckoutForm: true },
    });
    expect(r.evidence.some(e => e.id === 'review_authenticity')).toBe(false);
    expect(r.evidence.some(e => e.id === 'pricing_anomaly')).toBe(false);
    expect(r.verdict).toBe('unverified');
  });

  it('flags deep brand discounts with urgency as pricing anomaly, not urgency', () => {
    const r = verify({
      url: 'https://some-new-store-8812.com/',
      pageHints: { hasCheckoutForm: true, hasUrgencyMarkers: true, maxDiscountPercent: 80, deepDiscountBrands: 2 },
    });
    expect(r.evidence.some(e => e.id === 'pricing_anomaly')).toBe(true);
    expect(r.evidence.some(e => e.id === 'urgency_wording')).toBe(false);
  });

  it('lets a payment redirect override a verified merchant', () => {
    const r = verify({ url: 'https://amazon.com/', pageHints: { hasPaymentRedirect: true } });
    expect(r.verdict).toBe('danger');
    expect(r.rule).toBe('strong_danger_overrides_safe');
  });

  it('never accepts caller-supplied safe evidence', () => {
    const forged: EvidenceItem = {
      id: 'verified_merchant', tier: 'strong', direction: 'safe',
      confidence: 0.99, label: 'forged', detail: 'forged',
    };
    const r = verify({ url: 'https://paypal-secure.top/', extraEvidence: [forged] });
    expect(r.verdict).toBe('danger');
    expect(r.evidence.some(e => e.label === 'forged')).toBe(false);
  });

  it('does not double count a carried-over item the server already derived', () => {
    const first = verify({ url: 'https://paypal-secure.top/' });
    const again = verify({ url: 'https://paypal-secure.top/', extraEvidence: first.evidence });
    expect(again.evidence.filter(e => e.id === 'spoof_pattern')).toHaveLength(1);
  });

  it('rejects non-http(s) and malformed URLs', () => {
    expect(() => verify({ url: 'javascript:alert(1)' })).toThrow(VerifyInputError);
    expect(() => verify({ url: 'file:///etc/passwd' })).toThrow(VerifyInputError);
    expect(() => verify({ url: 'not a url' })).toThrow(VerifyInputError);
  });
});

describe('parseUrl()', () => {
  it('handles two-label public suffixes', () => {
    expect(parseUrl('https://www.amazon.co.uk/x').domain).toBe('amazon.co.uk');
    expect(parseUrl('https://shop.example.com.au/').domain).toBe('example.com.au');
    expect(parseUrl('https://www.amazon.com/').domain).toBe('amazon.com');
  });

  it('catches spoof patterns under a two-label suffix', () => {
    const r = verify({ url: 'https://paypal-secure.co.uk/' });
    expect(r.verdict).toBe('danger');
  });
});

describe('core/ boundary', () => {
  it('imports nothing outside core/', () => {
    const dir = path.dirname(new URL(import.meta.url).pathname);
    for (const f of readdirSync(dir).filter(f => f.endsWith('.ts'))) {
      const src = readFileSync(path.join(dir, f), 'utf8');
      for (const m of src.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+['"]([^'"]+)['"]/gm)) {
        const spec = m[1];
        const isTest = f.endsWith('.test.ts');
        const ok = spec.startsWith('./') || (isTest && (spec.startsWith('node:') || spec === 'vitest'));
        expect(ok, `${f} imports ${spec}`).toBe(true);
      }
    }
  });
});
