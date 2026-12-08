import { afterEach, describe, expect, it, vi } from 'vitest';
import { lookupOriginalListing, normalizeLens } from './original-listing';

const lensBody = {
  search_metadata: { status: 'Success' },
  visual_matches: [
    { position: 1, title: 'Galaxy Star Projector Night Light LED Lamp', link: 'https://www.aliexpress.com/item/1.html',
      source: 'AliExpress', price: { value: '$8.50*', extracted_value: 8.5, currency: '$' } },
    { position: 2, title: 'No price here', link: 'https://www.temu.com/x.html' },
    { position: 3, link: 'https://broken.example' },
  ],
};

describe('normalizeLens()', () => {
  it('keeps titled hits and reads the extracted price', () => {
    expect(normalizeLens(lensBody)).toEqual([
      { title: 'Galaxy Star Projector Night Light LED Lamp', link: 'https://www.aliexpress.com/item/1.html', price: 8.5, currency: '$' },
      { title: 'No price here', link: 'https://www.temu.com/x.html', price: null, currency: null },
    ]);
    expect(normalizeLens(null)).toEqual([]);
    expect(normalizeLens({ error: 'x' })).toEqual([]);
  });
});

describe('lookupOriginalListing()', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  const product = { name: 'Galaxy Star Projector Night Light Lamp', imageUrl: 'https://store.example/lamp.jpg', price: 49.99, currency: 'USD' };

  it('is off without the switch and key', async () => {
    expect(await lookupOriginalListing(product)).toEqual({ status: 'off' });
  });

  it('finds the listing through SerpApi and reports failures quietly', async () => {
    vi.stubEnv('ORIGINAL_LISTING_ENABLED', '1');
    vi.stubEnv('SERPAPI_API_KEY', 'test');
    const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify(lensBody), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const r = await lookupOriginalListing(product);
    expect(r.status).toBe('found');
    if (r.status === 'found') expect(r.listing.markup).toBe(5.9);
    expect(String(fetchMock.mock.calls[0][0])).toContain('engine=google_lens');

    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    expect(await lookupOriginalListing({ ...product, imageUrl: 'https://store.example/other.jpg' }))
      .toEqual({ status: 'failed', reason: 'serpapi_http_500' });

    expect(await lookupOriginalListing({ ...product, price: null })).toEqual({ status: 'no_product' });
  });
});
