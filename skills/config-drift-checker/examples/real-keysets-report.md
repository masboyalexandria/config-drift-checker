# Config drift — predarena vs token-radar

Compared **3 keys** across 2 envs (predarena: 2 keys, token-radar: 1 keys). **0 identical**, **3 findings**: 2 high, 1 medium, 0 low, 0 info. Secret-looking keys checked by presence only: 1 (values never printed).

| Severity | Class | Key | Detail |
|---|---|---|---|
| high | SECRET-PRESENCE | `PREDARENA_BUILDER_SECRET` | secret present in predarena, absent in token-radar (values never shown) |
| high | MISSING | `NEXT_PUBLIC_SOLANA_RPC_URL` | present in predarena, absent in token-radar |
| medium | MISSING | `MAKEFUN_OUTPUT_DIR` | present in token-radar, absent in predarena |

## Severity rules

- **high** — behavior-changing keys (timeouts, retries, endpoints, ports, pool sizes, feature flags, limits, secrets/auth): MISSING or VALUE-DRIFT here changes how the app runs.
- **medium** — everything else; TYPE-DRIFT (same meaning, different type) is capped at medium as a warning.
- **low** — cosmetic keys (log level, names, theme, locale…).
- **info** — EQUIVALENT: differs textually, identical after normalization (30s = 30000ms, trailing-slash URLs).

Normalization: durations to ms ("30s" = "30000ms" = 30000 under a *Ms key), "true"/true/1 booleans, "8080"/8080 numbers, URL trailing slashes, comma-strings vs lists. Secret-looking keys report presence per env only — values are never printed.

