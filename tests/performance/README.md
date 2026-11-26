# Performance checks

## Conservative HTTP probe

[`load-check.mjs`](load-check.mjs) uses Node's built-in `fetch` and has no
dependencies:

```bash
node tests/performance/load-check.mjs
BASE_URL=http://127.0.0.1:8080 RPS=2 DURATION_SECONDS=10 node tests/performance/load-check.mjs
node tests/performance/load-check.mjs --help
```

Defaults: `BASE_URL=http://127.0.0.1:8080`, `TARGET_PATH=/health`, `RPS=2`,
`DURATION_SECONDS=10`, `REQUEST_TIMEOUT_MS=3000`, `MAX_ERROR_RATE=0.05`.
It reports `p50Ms`, `p95Ms`, `p99Ms`, `errorRate` and status counts as JSON,
and exits non-zero if the error rate exceeds the threshold.

The guard refuses non-local hosts (anything other than loopback, `localhost`,
`.localhost`, `.test` or `.local`) unless `ALLOW_PROD_LOAD=1` is set. Setting
that flag is not approval by itself: uncontrolled or unannounced production
load is forbidden. Use a staging environment and coordinate with the on-call
owner before raising `RPS` or duration.

## Browser metrics: LCP, INP, CLS

The HTTP probe does not measure perceived page speed. Collect Core Web Vitals
from a browser, locally or on staging:

- Use Chrome DevTools Performance panel or Lighthouse against the built app.
- In Playwright/Chromium, inject a `PerformanceObserver` before navigation and
  capture `largest-contentful-paint`, `event` (INP) and `layout-shift` entries:
  LCP is the last largest-contentful-paint entry, INP is the worst interaction
  duration, CLS is the sum of non-hard-recent layout shifts.
- Record the URL, viewport, build/release id and whether the API was stubbed;
  never compare stubbed and live results as if they were equivalent.

Suggested starting budgets for the demo client (revisit with real devices):
LCP under 2.5 s, INP under 200 ms, CLS under 0.1 at the mobile viewport.

Browser measurement is observation, not load generation. Do not use a browser
trace session to flood a production host either.
