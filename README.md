# ShopSherpa

Is this store real? ShopSherpa scores online stores for scam risk.

The scoring engine lives in [`core/`](core/README.md) and has no web framework in it, so the browser extension API, the Verify API and the upcoming MCP server can all call the same `verify()`.

## Layout

- `core/`: scoring engine. Pure TypeScript, tested.
- `app/api/v1/verify`: public Verify API ([docs](docs/verify-api.md)).
- `app/api/extension/*`: endpoints the browser extension calls (`scan`, `visual-scan`, `report`, `feedback`).
- `lib/visual/`: ONNX screenshot model, feeds a medium-tier signal into `core/`.
- `app/` (pages), `components/`: the marketing site at shopsherpa.org.
- `lib/`: site plumbing (auth, Stripe, Supabase, email, rate limits, telemetry).

## Develop

```bash
npm ci
cp .env.example .env.local   # fill in keys; never commit them
npm run dev
npm test        # core/ tests
npm run typecheck
```

See `SECURITY_HARDENING.md` for production env vars and the Supabase schema.
