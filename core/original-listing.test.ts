import { describe, expect, it } from 'vitest';
import {
  currencySymbol, dropshipEvidence, findOriginalListing, titleOverlap, verify,
  type ImageMatch, type StoreProduct,
} from './index.js';

const lamp: StoreProduct = { name: 'Galaxy Star Projector Night Light Lamp', price: 49.99, currency: 'USD' };

const matches: ImageMatch[] = [
  { title: 'Galaxy Projector Star Night Light LED Lamp for Bedroom', link: 'https://www.aliexpress.com/item/1005001.html', price: 8.5, currency: '$' },
  { title: 'Galaxy Star Projector Night Light', link: 'https://www.amazon.com/dp/B0X', price: 25, currency: '$' },
  { title: 'Unrelated bluetooth speaker', link: 'https://www.temu.com/goods.html?id=1', price: 3, currency: '$' },
];

describe('findOriginalListing()', () => {
  it('picks the matching wholesale listing, not a retail one or a lookalike', () => {
    const l = findOriginalListing(lamp, matches);
    expect(l?.marketplace).toBe('AliExpress');
    expect(l?.matchConfidence).toBe('high');
    expect(l?.markup).toBe(5.9);
  });

  it('prefers a title match over a cheaper photo-only match', () => {
    const l = findOriginalListing(lamp, matches);
    expect(l?.price).toBe(8.5); // the $3 Temu hit is photo-only (medium)
  });

  it('falls back to a medium match when no title agrees', () => {
    const l = findOriginalListing({ ...lamp, name: 'Dreamy Bedroom Glow' }, matches);
    expect(l?.matchConfidence).toBe('medium');
    expect(l?.price).toBe(3);
  });

  it('ignores other currencies, pricier hits and missing store prices', () => {
    expect(findOriginalListing({ ...lamp, currency: 'GBP' }, matches)).toBeNull();
    expect(findOriginalListing({ ...lamp, price: 2 }, matches)).toBeNull();
    expect(findOriginalListing({ ...lamp, price: null }, matches)).toBeNull();
  });
});

describe('dropshipEvidence()', () => {
  it('a solid match at 3x or more is weak dropship evidence', () => {
    const e = dropshipEvidence(findOriginalListing(lamp, matches));
    expect(e?.id).toBe('dropship_marker');
    expect(e?.tier).toBe('weak');
  });

  it('a small markup or a photo-only match adds nothing', () => {
    const cheap = findOriginalListing({ ...lamp, price: 15 }, matches);
    expect(cheap?.markup).toBeLessThan(3);
    expect(dropshipEvidence(cheap)).toBeNull();
    expect(dropshipEvidence(findOriginalListing({ ...lamp, name: 'Dreamy Bedroom Glow' }, matches))).toBeNull();
  });

  it('alone it gives caution, never danger', () => {
    const e = dropshipEvidence(findOriginalListing(lamp, matches))!;
    const r = verify({ url: 'https://galaxy-glow-store.com/p/lamp', extraEvidence: [e] });
    expect(r.verdict).toBe('caution');
  });

  it('a registry merchant stays trusted', () => {
    const e = dropshipEvidence(findOriginalListing(lamp, matches))!;
    const r = verify({ url: 'https://www.amazon.com/dp/B0X', extraEvidence: [e] });
    expect(r.verdict).toBe('trusted');
  });
});

describe('helpers', () => {
  it('compares currency codes and symbols', () => {
    expect(currencySymbol('USD')).toBe('$');
    expect(currencySymbol('$')).toBe('$');
    expect(currencySymbol('US$')).toBe('$');
    expect(currencySymbol('GBP')).toBe('£');
  });

  it('scores title overlap on the store title', () => {
    expect(titleOverlap('Galaxy Star Projector', 'star galaxy projector lamp')).toBe(1);
    expect(titleOverlap('Galaxy Star Projector', 'speaker')).toBe(0);
  });
});
