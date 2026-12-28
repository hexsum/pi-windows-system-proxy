# Changelog

## 0.2.0 — Initial public preview

First public MIT preview. GitHub repository/tag publication is in progress; this entry does not confirm that the tag or a Release download is already available. **npm has not been published.**

### Fixed

- **Startup race:** session startup now awaits `manager.ready`, and requests arriving during initialization use a bounded queue with cancellation support instead of failing immediately in the waiting state. Initialization failures/timeouts retain managed-dispatcher fail-closed behavior; pending initialization never permits silent direct access.
- **35 isolated tests pass**, including immediate-first-request, initialization-failure, queue-bound, and cancellation regressions. This does not establish complete real Pi/Pi Web end-to-end or long-running acceptance.
- Backends that already loaded 0.1.x require a **full restart** to activate the fix; `/reload` alone is not sufficient to guarantee replacement of process-level state.

### Public release preparation

- Add generic English and Simplified Chinese documentation, MIT license, contributor guidance, private security disclosure policy, and Git attributes.
- Document managed-dispatcher-only coverage, explicit proxy precedence, no telemetry, and the difference between isolated tests and full Pi/Pi Web acceptance.
- Prepare Windows Node 24 CI with build, unit/native/watcher/lifecycle tests and actual Pi loader smoke, without model keys or machine-specific host paths.
- Prepare manual npm packaging/publishing workflow: dry-run by default, no tag-push publishing, no secret tokens, optional npm-configured GitHub OIDC trusted publishing, and explicit approval required for any live publication.
- Set the publishable 0.2.0 MIT manifest to load precompiled `dist/index.js`; add `scripts/build.mjs`. Include the native helper executable and native source, with prebuilt `dist/bin` committed in the release tag so Git installation needs no build step.
- Git install target: `git:github.com/hexsum/pi-windows-system-proxy@v0.2.0`, once the repository/tag are available, independent of npm publication. npm registry target: `npm:pi-windows-system-proxy@0.2.0`, **not available until publication is confirmed**.
- Confirm local tarball installation and Pi registration using `pi install "npm:pi-windows-system-proxy@file:/path/to/pi-windows-system-proxy-0.2.0.tgz"`: a standard npm-managed copy, not a live development path. Future Release tarballs can use the same method.
- GitHub CI execution/results remain to be confirmed in the repository; local isolated regressions are not a claim that GitHub CI has passed.

## 0.1.0 — Private prototype

Not a public release.

- Event-driven Windows static system-proxy following with native registry notifications and no periodic polling.
- Process-wide shared manager, session reference counting, handoff leases, and conditional cleanup.
- Windows static bypass matching, loopback protection, and graceful HTTP pool retirement.
- Explicit proxy environment variables / host `httpProxy` priority and managed-request fail-closed errors.
- `/system-proxy status|on|off|retry` commands.
- Isolated policy, lifecycle, environment, HTTP CONNECT, streaming, WebSocket, and native registry tests; initial actual Pi loader smoke without model requests.
- No claim of completed long-running acceptance across all Pi/Pi Web combinations.
