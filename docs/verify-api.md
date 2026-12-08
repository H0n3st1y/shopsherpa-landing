# ShopSherpa Verify API (v1)

Ask "is this store real?" before an agent or app pays. Free, no key, rate limited.

```
GET  https://shopsherpa.org/api/v1/verify?url=https://store.example/product
POST https://shopsherpa.org/api/v1/verify      {"url": "https://store.example/product"}
```

## Response

```json
{
  "url": "https://paypal-secure.co.uk/",
  "domain": "paypal-secure.co.uk",
  "verdict": "danger",
  "score": 9,
  "summary": "...",
  "reasons": [
    { "id": "spoof_pattern", "tier": "strong", "direction": "danger",
      "confidence": 0.88, "label": "Brand-impersonation domain pattern", "detail": "..." }
  ],
  "checks": {
    "registry": true,
    "threatFeed": true,
    "domainAge": { "status": "found", "registeredAt": "2026-12-02T00:00:00.000Z", "ageDays": 5 },
    "pageRead": { "status": "used", "pageType": "product" },
    "originalListing": { "status": "found" }
  },
  "originalListing": {
    "marketplace": "AliExpress", "url": "https://www.aliexpress.com/item/...", "title": "...",
    "price": 8.5, "currency": "$", "storePrice": 49.99, "markup": 5.9, "matchConfidence": "high"
  },
  "rule": "strong_danger",
  "checkedAt": "2026-12-07T03:30:00.000Z",
  "apiVersion": "2026-12-07"
}
```

## Verdicts

| verdict      | what an agent should do |
|--------------|-------------------------|
| `trusted`    | Known merchant or established brand domain, no strong danger. OK to buy. |
| `unverified` | Nothing proves it is real, nothing proves it is fake. Ask the human before paying. |
| `caution`    | Some risk signals (young domain, risky TLD, ...). Ask the human, show `reasons`. |
| `danger`     | Threat-feed hit, impersonation domain, or two medium signals agree. Do not pay. |

`score` is 0 to 100, higher is safer. `unverified` is capped at 50. Use `verdict` for decisions; `score` is for display.

## What it checks today

- Verified-merchant registry (10 large brands).
- Threat-feed snapshot (phishing, scam shops, dropship fronts).
- Impersonation patterns in the domain name, risky TLDs.
- Domain age from RDAP: under 30 days is medium risk, under 180 days is weak risk. Old age is never counted as proof of safety.

If the RDAP lookup fails, `checks.domainAge.status` is `"unavailable"` and the verdict is computed without it. It never makes a result safer.

### Page reading (off by default)

With `PAGE_READER_ENABLED=1` and `ANTHROPIC_API_KEY` set, the server fetches the page itself and Claude (`claude-haiku-5-5`, override with `PAGE_READER_MODEL`) reports what is on it: checkout form, payment links and methods, discounts, urgency tactics, review red flags, return policy and contact details, "official store" claims, and text aimed at AI agents. The model never sets the verdict. `core/page-observations.ts` maps its observations to evidence, and every flag must quote text that really is on the page.

New evidence it can produce: `agent_manipulation` (strong), `invalid_payment_dest` (strong, payment only by crypto, gift card, wire or P2P apps), `checkout_redirect` (strong, payment link to an unrelated domain), `brand_claim_mismatch` (medium), `review_authenticity` (medium), `pricing_anomaly` (medium), `urgency_wording` and `thin_policies` (weak).

`checks.pageRead.status` is `used`, `failed` (with a `reason`) or `off`. A failed read falls back to URL evidence only and never makes a result safer. The fetch blocks private and internal addresses, allows ports 80 and 443 only, 3 redirects, 5 seconds and 2 MB. Expect up to about 10 extra seconds per call while it is on.

### Original listing: dropship detector (off by default)

With `ORIGINAL_LISTING_ENABLED=1` and `SERPAPI_API_KEY` set, the server reads the product photo and price from the page (JSON-LD or product meta tags), runs a Google Lens reverse image search through SerpApi, and looks for the same item on wholesale marketplaces (AliExpress, Alibaba, 1688, Temu, DHgate, Made-in-China, Banggood, CJdropshipping).

- `originalListing` is the cheapest wholesale match in the store's currency, or `null`. `matchConfidence` is `high` when the product titles agree as well as the photo, `medium` for a photo-only match.
- A `high` match at 3x markup or more adds a **weak** `dropship_marker`. Dropshipping is legal, so on its own this gives `caution` at most, never `danger`.
- ShopSherpa never redirects anyone. The agent decides whether to offer the original listing to the person.
- `checks.originalListing.status`: `found`, `not_found`, `no_product` (no single product with a price on the page), `failed` (with `reason`) or `off`.
- Skipped for registry merchants. Each uncached lookup costs one SerpApi search; results are cached per image for 24 hours per server instance.

## Errors

| status | error            | meaning |
|--------|------------------|---------|
| 400    | `invalid_request` / `invalid_url` | Missing url, or not an absolute http(s) URL. |
| 429    | `rate_limited`   | 60 requests per 10 minutes per IP. See `Retry-After`. |

## Not in v1

- No page content is fetched or accepted. Results come from the URL, the registry, the feed and domain age.
- No API keys or higher limits yet.
