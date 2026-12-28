# Changelog

## 0.2.1 — Pi Web native proxy synchronization

- In Pi Web processes, sync Windows static proxy changes to Pi Web's own `/api/http-proxy` setting so the Network proxy switch and address reflect actual state (no separate env-var text conflict).
- Avoid injecting `HTTP_PROXY`/`HTTPS_PROXY` in Pi Web mode; keep only `NO_PROXY` for loopback/bypass and let Pi Web's dispatcher apply the proxy. Generic Pi CLI mode retains the own-dispatcher path.
- Recover plugin-owned settings after restart and yield to manually configured Pi Web/external proxy settings.
- Isolated test suite expanded to 42 tests, including Pi Web API synchronization scenarios.

## 0.2.0 — Initial public preview

First public MIT preview, available through the GitHub release tag and npm registry.

### Fixed

- **Startup race:** session startup now awaits `manager.ready`, and requests arriving during initialization use a bounded queue with cancellation support instead of failing immediately in the waiting state. Initialization failures/timeouts retain managed-dispatcher fail-closed behavior; pending initialization never permits silent direct access.
- **35 isolated tests pass**, including immediate-first-request, initialization-failure, queue-bound, and cancellation regressions. This does not establish complete real Pi/Pi Web end-to-end or long-running acceptance.
- Backends that already loaded 0.1.x require a **full restart** to activate the fix; `/reload` alone is not sufficient to guarantee replacement of process-level state.

### Public release preparation

- MIT license, generic English and Simplified Chinese documentation, contributor guidance, private security disclosure policy, and Git attributes.
- Document managed-dispatcher-only coverage, explicit proxy precedence, no telemetry, and the difference between isolated tests and full Pi/Pi Web acceptance.
- Precompiled `dist/index.js` entry plus `scripts/build.mjs`; native helper executable and source under `native/`; prebuilt `dist/` and `bin/` committed in the release tag so Git and npm installs need no build step.
- Git install target: `git:github.com/hexsum/pi-windows-system-proxy@v0.2.0`.
- npm install target: `npm:pi-windows-system-proxy@0.2.0`.

## 0.1.0 — Private prototype

Not a public release.

- Event-driven Windows static system-proxy following with native registry notifications and no periodic polling.
- Process-wide shared manager, session reference counting, handoff leases, and conditional cleanup.
- Windows static bypass matching, loopback protection, and graceful HTTP pool retirement.
- Explicit proxy environment variables / host `httpProxy` priority and managed-request fail-closed errors.
- `/system-proxy status|on|off|retry` commands.
- Isolated policy, lifecycle, environment, HTTP CONNECT, streaming, WebSocket, and native registry tests; initial actual Pi loader smoke without model requests.
- No claim of completed long-running acceptance across all Pi/Pi Web combinations.
