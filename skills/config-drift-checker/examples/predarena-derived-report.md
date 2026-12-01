# Config drift — dev vs staging vs prod

Compared **12 keys** across 3 envs (dev: 12 keys, staging: 12 keys, prod: 11 keys). **1 identical**, **11 findings**: 2 high, 7 medium, 0 low, 2 info. Secret-looking keys checked by presence only: 1 (values never printed).

| Severity | Class | Key | Detail |
|---|---|---|---|
| high | SECRET-PRESENCE | `auth.builderSecret` | secret present in dev, staging, absent in prod (values never shown) |
| high | VALUE-DRIFT | `drip.dailyCap` | normalized values differ: dev=300, staging=300, prod=100 |
| medium | VALUE-DRIFT | `next.partialPrefetching` | normalized values differ: dev=true, staging=true, prod=false |
| medium | TYPE-DRIFT | `drip.amountSol` | same meaning, different types: dev=0.02 (number), staging=0.02 (number), prod="0.02" (string) — strict type checks in code will treat these differently |
| medium | TYPE-DRIFT | `drip.minBalanceSol` | same meaning, different types: dev=0.01 (number), staging=0.01 (number), prod="0.01" (string) — strict type checks in code will treat these differently |
| medium | TYPE-DRIFT | `market.dataSize` | same meaning, different types: dev=443 (number), staging=443 (number), prod="443" (string) — strict type checks in code will treat these differently |
| medium | TYPE-DRIFT | `market.decimals` | same meaning, different types: dev=6 (number), staging=6 (number), prod="6" (string) — strict type checks in code will treat these differently |
| medium | TYPE-DRIFT | `market.swapFeeBps` | same meaning, different types: dev=200 (number), staging=200 (number), prod="200" (string) — strict type checks in code will treat these differently |
| medium | TYPE-DRIFT | `next.cacheComponents` | same meaning, different types: dev=true (boolean), staging="true" (string), prod="true" (string) — strict type checks in code will treat these differently |
| info | EQUIVALENT | `drip.cooldown` | differs textually, identical after normalization (600000ms): dev="10m", staging=600000, prod="600s" |
| info | EQUIVALENT | `solana.rpcUrl` | differs textually, identical after normalization (https://api.devnet.solana.com): dev="https://api.devnet.solana.com", staging="https://api.devnet.solana.com/", prod="https://api.devnet.solana.com" |

## Severity rules

- **high** — behavior-changing keys (timeouts, retries, endpoints, ports, pool sizes, feature flags, limits, secrets/auth): MISSING or VALUE-DRIFT here changes how the app runs.
- **medium** — everything else; TYPE-DRIFT (same meaning, different type) is capped at medium as a warning.
- **low** — cosmetic keys (log level, names, theme, locale…).
- **info** — EQUIVALENT: differs textually, identical after normalization (30s = 30000ms, trailing-slash URLs).

Normalization: durations to ms ("30s" = "30000ms" = 30000 under a *Ms key), "true"/true/1 booleans, "8080"/8080 numbers, URL trailing slashes, comma-strings vs lists. Secret-looking keys report presence per env only — values are never printed.

