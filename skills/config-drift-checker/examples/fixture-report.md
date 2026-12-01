# Config drift — dev vs staging vs prod

Compared **12 keys** across 3 envs (dev: 12 keys, staging: 12 keys, prod: 10 keys). **1 identical**, **11 findings**: 5 high, 1 medium, 1 low, 4 info. Secret-looking keys checked by presence only: 1 (values never printed).

| Severity | Class | Key | Detail |
|---|---|---|---|
| high | SECRET-PRESENCE | `auth.signingSecret` | secret present in dev, staging, absent in prod (values never shown) |
| high | MISSING | `feature.newCheckout` | present in dev, staging, absent in prod |
| high | VALUE-DRIFT | `db.poolSize` | normalized values differ: dev=10, staging=10, prod=5 |
| high | VALUE-DRIFT | `http.retries` | normalized values differ: dev=2, staging=2, prod=0 |
| high | VALUE-DRIFT | `service.port` | normalized values differ: dev=8080, staging=8080, prod=9090 |
| medium | TYPE-DRIFT | `feature.betaBanner` | same meaning, different types: dev=true (boolean), staging="true" (string), prod="true" (string) — strict type checks in code will treat these differently |
| low | VALUE-DRIFT | `log.level` | normalized values differ: dev=info, staging=debug, prod=info |
| info | EQUIVALENT | `api.baseUrl` | differs textually, identical after normalization (https://api.example.com): dev="https://api.example.com", staging="https://api.example.com/", prod="https://api.example.com" |
| info | EQUIVALENT | `cache.ttlSeconds` | differs textually, identical after normalization (300000ms): dev=300, staging="5m", prod="300" |
| info | EQUIVALENT | `cors.allowedOrigins` | differs textually, identical after normalization ([https://app.example.com, https://admin.example.com]): dev=["https://app.example.com", "https://admin.example.com"], staging=["https://app.example.com", "https://admin.example.com"], prod="https://app.example.com,https://admin.example.com" |
| info | EQUIVALENT | `http.timeoutMs` | differs textually, identical after normalization (30000ms): dev="30s", staging=30000, prod="30000" |

## Severity rules

- **high** — behavior-changing keys (timeouts, retries, endpoints, ports, pool sizes, feature flags, limits, secrets/auth): MISSING or VALUE-DRIFT here changes how the app runs.
- **medium** — everything else; TYPE-DRIFT (same meaning, different type) is capped at medium as a warning.
- **low** — cosmetic keys (log level, names, theme, locale…).
- **info** — EQUIVALENT: differs textually, identical after normalization (30s = 30000ms, trailing-slash URLs).

Normalization: durations to ms ("30s" = "30000ms" = 30000 under a *Ms key), "true"/true/1 booleans, "8080"/8080 numbers, URL trailing slashes, comma-strings vs lists. Secret-looking keys report presence per env only — values are never printed.

