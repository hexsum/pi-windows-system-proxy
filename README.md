# Windows system static proxy event following for Pi

[简体中文](README.zh-CN.md)

A process-level Pi extension that follows the current Windows user's **static system proxy through events, not periodic polling**. It does not change Windows proxy settings or system routing.

**0.2.1 — initial public preview.** Source and release: <https://github.com/hexsum/pi-windows-system-proxy>. The startup-race fix has passed isolated regression tests. Install from GitHub or npm. This preview does not imply comprehensive Pi/Pi Web end-to-end or long-running validation.

## Requirements and installation

- Windows with .NET Framework 4.x; the native helper is built with the installed Framework compiler, not modern .NET.
- Node.js >=22.19.0; tested with Node.js 24. A Pi host is required to use the extension.
- Runtime dependency: `undici` **8.12.4**. `@earendil-works/pi-coding-agent` is an **optional peer**, provided by the host rather than bundled as another runtime host.

Install from the verified GitHub release tag (no npm registry publication required):

```text
pi install git:github.com/hexsum/pi-windows-system-proxy@v0.2.1
```

Install from npm:

```text
pi install npm:pi-windows-system-proxy@0.2.1
```

The 0.2.1 package uses precompiled `dist/index.js` and includes `bin/ProxyWatch.exe` and native source under `native/`. The `v0.2.1` Git tag includes committed prebuilt `dist` and `bin` artifacts: Pi's Git installer runs `npm install` without a build by default. End users do not need a compiler or install-time build step.

### Install a local package tarball

Pi's package manager has been verified to accept a local `.tgz` through its npm source syntax:

```text
pi install "npm:pi-windows-system-proxy@file:/path/to/pi-windows-system-proxy-0.2.1.tgz"
```

Replace the placeholder with the absolute path to a locally built or downloaded tarball. This installs a **standard npm-managed copy and registers it with Pi**, not a live development checkout; npm registry publication is not required. A GitHub Release tarball can use this same path. Plain `npm install <path-to-tarball.tgz>` installs an npm package but does not itself register it with Pi.

After registering the extension, fully restart the Pi backend (including Pi Web, if used). `pi list` confirms registration, not that an already-running backend has loaded it. Local development installation uses `pi install <absolute-path-to-checkout>`.

## How it works

- Sessions in the same process share a single manager and native helper.
- The .NET Framework helper blocks on `RegNotifyChangeKeyValue` and `WaitForMultipleObjects`, observing `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings` and its subtree. It registers notifications before reading snapshots and suppresses unchanged snapshots.
- Node uses a **one-shot 50 ms debounce** after an event and a **one-shot 5 s startup timeout**. Neither is a polling timer. There is no periodic proxy health probe or automatic repeated helper restart.
- A stable Undici dispatcher updates routing and connection pools when configuration changes. Existing requests are allowed to drain where possible; registry state is not queried per packet.
- Normal final-session shutdown restores dispatcher/environment state only while the extension still owns it. Reload/new/resume/fork handoffs retain a process-level lease. The helper exits when its parent exits.
- Normal operation does not replace global `fetch`; it bridges through the Undici global dispatcher.

### Pi Web integration

When the extension runs inside Pi Web, it synchronizes Pi Web's own **Network proxy** setting through the local `/api/http-proxy` route instead of fighting it with a second dispatcher. Enabling the Windows static proxy turns the settings switch on and shows the address; turning it off disables the setting again. `HTTP_PROXY`/`HTTPS_PROXY` are not injected into the Pi Web process in this mode, so the settings page stays consistent; only `NO_PROXY` is maintained for loopback/bypass. Pi Web itself then applies the proxy to its managed requests. Outside Pi Web (Pi CLI), the extension uses its own Undici dispatcher and environment synchronization as before.

## Supported configuration and precedence

Supported: current-user static HTTP(S) proxy settings, a single proxy address or complete HTTP/HTTPS mappings, Windows static bypass entries (`<local>`, host/IP wildcards, optional ports). Loopback always connects directly. Private address ranges are **not** automatically bypassed.

**Explicit settings win.** Existing `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` (including lowercase aliases), or Pi `httpProxy` put automatic management on standby. A later explicit host `httpProxy` causes it to yield. External changes to environment variables it owns are reported rather than overwritten at the next configuration application. Restart the host after changing explicit settings so its own proxy logic can apply them.

`ProxyEnable` controls static enablement; the corresponding Connections flag need not be updated atomically. Debouncing reduces intermediate snapshots but does not make multi-field registry writes transactional.

**Unsupported:** PAC/WPAD, SOCKS-only configurations, proxy URLs with embedded credentials, incomplete HTTP/HTTPS mappings, per-connection VPN/RAS settings, and WinHTTP settings. PAC/WPAD detection uses `DefaultConnectionSettings` flags; unreadable flags together with a stored PAC URL are conservatively rejected. This is not a complete implementation of every Windows proxy mechanism.

## Failure boundaries — not a system-wide kill switch

**Startup race fixed in 0.2.0:** session startup awaits `manager.ready`; requests arriving during initialization use a bounded queue with cancellation support instead of failing simply because the dispatcher is still waiting. The fix has passed isolated regressions for an immediate first request, initialization failure, queue bounds, and cancellation.

Pending initialization never permits silent direct access. On startup timeout, unsupported PAC/WPAD, invalid configuration, or helper failure, **new non-loopback requests through the managed dispatcher fail closed**. Loopback remains usable. An unreachable proxy causes request errors, not automatic direct fallback.

This guarantee applies **only to the managed dispatcher**:

- Child environment variables may retain the last successful configuration after an error. Independent tools are not thereby blocked.
- Existing WebSocket/streaming connections do not migrate; existing MCP processes and workers do not receive updated environment variables.
- Workers, browsers, independent HTTP agents, custom fetch implementations, explicit third-party dispatchers, raw sockets, and tools that ignore proxy variables are not guaranteed to follow.
- Exported `NO_PROXY` is only a portable subset of Windows bypass rules. Child-process matching can differ or be broader; the managed dispatcher implements its own Windows static matching.
- If another component replaces the global dispatcher, the extension reports an ownership conflict rather than repeatedly taking it back. Resolve the conflict and restart the backend for full cleanup.
- Disabling an HTTP proxy does not disable TUN interfaces, VPNs, or system routing.

## Commands

```text
/system-proxy status
/system-proxy off
/system-proxy on
/system-proxy retry
```

Commands affect **all sessions sharing that backend process**. `off` restores the previous request mechanism and still-owned environment variables; it does not force system-wide direct access. The switch is process-local and automatic following is enabled again after restart. Fix a failed helper/configuration before using `retry` or restarting.

## Privacy and security

**No telemetry.** The extension does not automatically send proxy settings to external services, or persist proxy settings/request contents/accounts to log files. Actual application network requests still leave the machine according to the selected proxy/bypass rules and system routing. This is not an offline or anonymity guarantee. Status output and diagnostics may reveal proxy endpoints; redact them before sharing.

Report vulnerabilities through [GitHub private security advisories](https://github.com/hexsum/pi-windows-system-proxy/security/advisories/new) if private reporting is enabled. See [SECURITY.md](SECURITY.md).

## Validation and maintenance

The isolated test suite passes **42 tests**, including startup immediate-first-request, initialization-failure, bounded-queue, cancellation, and Pi Web native-setting synchronization regressions. It also covers policy parsing, PAC/WPAD rejection, bypass matching, HTTP CONNECT forwarding, no silent direct fallback, streaming continuity, new Undici WebSocket connections, lifecycle/ownership handling, environment aliases, and cancellation/error handling. Native tests use temporary registry keys and clean them up; they do not rewrite the real system proxy. Initial smoke checks exercised the actual Pi loader without model requests, read-only system snapshots, and a simulated two-session lifecycle.

**Not all Pi/Pi Web combinations have completed long-running end-to-end acceptance.** Real provider API/SSE/WebSocket traffic, host upgrades, third-party tools, existing/new MCP processes, and workers require deployment-specific validation. Isolated tests are not evidence that all production traffic is covered.

For local development and builds see [CONTRIBUTING.md](CONTRIBUTING.md). After upgrades or rollback, fully restart the backend; `/reload` alone is not guaranteed to replace a process singleton. **If 0.1.x or 0.2.0 was already loaded, a complete backend restart is required to activate the 0.2.1 Pi Web synchronization and earlier startup fix.** Remove the installed source using `pi remove <the-source-used-for-installation>`, then restart. Prefer removing only this package registration over replacing an entire settings file.

## License

[MIT](LICENSE) — Copyright (c) 2026 pi-windows-system-proxy contributors.
