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
    "domainAge": { "status": "found", "registeredAt": "2026-12-02T00:00:00.000Z", "ageDays": 5 }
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

`score` is 0 to 100, higher is safer. Use `verdict` for decisions; `score` is for display.

## What it checks today

- Verified-merchant registry (10 large brands).
- Threat-feed snapshot (phishing, scam shops, dropship fronts).
- Impersonation patterns in the domain name, risky TLDs.
- Domain age from RDAP: under 30 days is medium risk, under 180 days is weak risk. Old age is never counted as proof of safety.

If the RDAP lookup fails, `checks.domainAge.status` is `"unavailable"` and the verdict is computed without it. It never makes a result safer.

## Errors

| status | error            | meaning |
|--------|------------------|---------|
| 400    | `invalid_request` / `invalid_url` | Missing url, or not an absolute http(s) URL. |
| 429    |                  | Rate limited: 60 requests per 10 minutes per IP. See `Retry-After`. |
| 503    | `unavailable`    | Rate limiter unreachable; retry shortly. |

## Not in v1

- No page content is fetched or accepted. Results come from the URL, the registry, the feed and domain age.
- No API keys or higher limits yet.
