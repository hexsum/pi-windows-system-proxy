# Contributing

Contributions are licensed under the [MIT license](LICENSE). Submit focused changes with tests to:
https://github.com/hexsum/pi-windows-system-proxy

This is a small, low-maintenance Pi plugin. Please keep contributions focused, avoid unnecessary infrastructure, and preserve the documented privacy and failure boundaries.

## Development environment

Use Windows, Node.js 24, npm, and the Windows .NET Framework 4.x compiler. Keep `package-lock.json` in sync when changing dependencies. The runtime dependency is `undici` 8.12.4; `@earendil-works/pi-coding-agent` is an optional peer provided by the host.

From the checkout root:

```powershell
npm ci --ignore-scripts --omit=peer
npm run build
npm run build:native
npm test
npm run test:native
npm run test:watcher
npm run test:extension
```

`npm run build` runs `scripts/build.mjs` and produces the compiled runtime under `dist/`, with `dist/index.js` as the Pi entry. `build:native` uses the installed Windows .NET Framework `csc.exe`; no downloaded C# compiler is needed. Legacy compiler output is rebuildable but not guaranteed byte-for-byte reproducible (PE timestamps/MVIDs can vary).

The native test writes only a temporary key in its dedicated test namespace and removes it. Watcher/lifecycle smoke checks are read-only for system settings; run them in isolated processes, not inside an existing Pi backend. These checks do not require model API keys and are not provider-network acceptance tests.

### Actual Pi loader smoke

Install the actual host for testing only, without adding it to the package manifest/lockfile:

```powershell
npm install --no-save --package-lock=false --ignore-scripts --omit=peer @earendil-works/pi-coding-agent
$hostRoot = Join-Path ((npm root).Trim()) '@earendil-works/pi-coding-agent'
node scripts/test-pi-loader.mjs $hostRoot
node scripts/test-pi-loader.mjs $hostRoot ./dist/index.js
```

These commands check source and prebuilt entries through the real Pi loader without starting a session or making model requests.

### Package locally

```powershell
npm run build
npm run build:native
npm pack --ignore-scripts --dry-run
npm pack --ignore-scripts
```

The package includes precompiled `dist/`, `bin/ProxyWatch.exe`, and native source. Git-installed packages include committed `dist` and `bin`, so end users do not need a compiler or install-time build step.

## Behavior and regression expectations

- Preserve event-driven behavior: no periodic registry polling, health probes, or automatic retry loop.
- Keep explicit proxy environment / Pi `httpProxy` precedence, ownership checks, and managed-dispatcher-only fail-closed boundaries.
- Session startup awaits `manager.ready`; initial requests use a bounded queue with cancellation support. Pending initialization must never open a silent direct-access path.
- Keep timeout, invalid-configuration, and unsupported PAC/WPAD failures closed for managed non-loopback requests.
- Do not advertise control of independent tools, workers, existing subprocesses, or existing WebSocket connections.

Use synthetic endpoints and temporary test data. Do not commit credentials, model keys, proxy settings, personal paths/usernames, private server/subnet details, knowledge-base locations, local backups, or complete host settings. Redact proxy endpoints and sensitive host configuration from shared logs or status output. For vulnerabilities, follow [SECURITY.md](SECURITY.md), not public issues.

## Release notes

Maintainers bump the version, update `CHANGELOG.md`, rebuild `dist/` and the native helper, run the local checks above, commit the reviewed artifacts, tag the release, and optionally publish the exact tagged package with `npm publish --access public`. Do not publish from an untagged working tree. Check `npm pack --dry-run` output for private data before publishing. Publishing is manual; there is no automated release pipeline.
