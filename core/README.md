# core/: ShopSherpa scoring engine

This folder is the product. Everything else in the repo is a transport or a marketing page.

`verify({ url, pageHints?, extraEvidence? })` takes a store URL and returns a verdict:

| verdict      | meaning |
|--------------|---------|
| `trusted`    | Strong safe evidence (merchant registry or established brand domain) and no strong danger. |
| `unverified` | Nothing proves the store is real, nothing proves it is fake. An agent should not treat this as safe. |
| `caution`    | Weak evidence, or a single medium signal. |
| `danger`     | A strong danger signal (threat feed, spoof domain, payment redirect), or two medium signals agree. |

`band` and `signals` keep the browser extension's older shape so the live extension is unchanged.

## Rules

- Pure and deterministic. No Next.js, no network, no LLM, no env vars. `npm test` fails if a file here imports from outside `core/`.
- Fail closed. Only http(s) URLs. Callers can add danger evidence, never safe evidence.
- Missing page hints mean "unknown", not "absent". With no hints, only URL evidence is used.

## Files

- `verify.ts`: the entry point. Transports call this.
- `evidence.ts`: the tier-based decision rules (`decide`) and template text.
- `signals.ts`: one function per signal, plus URL parsing.
- `page-observations.ts`: maps what the page reader saw (lib/page-reader/) to page hints and danger evidence. Quotes must appear in the page text.
- `original-listing.ts`: dropship detector. Picks the wholesale listing a store resells from reverse image search hits and emits weak `dropship_marker` at 3x markup or more.
- `merchants.ts`: the verified-merchant registry.
- `threat-feed.ts`, `threat-feed.data.ts`: blocklist lookup and the generated snapshot.
- `rdap.ts`: pure parser for RDAP registration dates (the fetch is in `lib/domain-age.ts`).
- `types.ts`: shared types and band metadata.

## Known gaps (next steps for the Verify API)

- The merchant registry is 10 big brands, all `.com`. `trusted` will be rare until it grows.
- The threat feed is a static snapshot and the ingest script is not in this repo.
- `parseUrl` handles common two-label suffixes (co.uk, com.au, ...), not the full Public Suffix List.
- Domain age (RDAP) is in; WHOIS privacy, certificate and hosting data are not.
