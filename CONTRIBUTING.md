# Contributing

Contributions are licensed under the [MIT license](LICENSE). Submit focused changes with tests to:
https://github.com/hexsum/pi-windows-system-proxy

0.2.0 is the initial public preview. The startup-race fix has passed 35 isolated tests, including immediate-first-request, initialization-failure, bounded-queue, and cancellation regressions. Comprehensive real Pi/Pi Web end-to-end and long-running acceptance remains incomplete. GitHub repository/tag publication is in progress; **npm has not been published**. Do not infer a successful GitHub CI run from local test results.

## Development environment

Use Windows, Node.js 24, npm, and the Windows .NET Framework 4.x compiler. Keep the npm lockfile in sync when changing dependencies. The runtime dependency is `undici` 8.12.4; the Pi host is an optional peer, not another bundled host.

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

`npm run build` runs `scripts/build.mjs` and produces the compiled runtime under `dist/`, with `dist/index.js` as the Pi entry. `build:native` uses the installed Framework `csc.exe`, with no downloaded C# compiler. Legacy compiler output is rebuildable but not guaranteed byte-for-byte reproducible (PE timestamps/MVIDs can vary).

The native test writes only a fresh temporary key in its dedicated test namespace and removes it. Watcher/lifecycle smoke checks read actual system settings without changing them. Run smoke tests in isolated processes, not inside an existing Pi backend. These checks do not require model API keys and do not constitute provider-network acceptance tests.

### Actual Pi loader smoke

Install the actual host for testing only, without adding it to the package manifest/lockfile:

```powershell
npm install --no-save --package-lock=false --ignore-scripts --omit=peer @earendil-works/pi-coding-agent
$hostRoot = Join-Path ((npm root).Trim()) '@earendil-works/pi-coding-agent'
node scripts/test-pi-loader.mjs $hostRoot
node scripts/test-pi-loader.mjs $hostRoot ./dist/index.js
```

These commands check the source and prebuilt release entries using the real Pi loader, without starting a session or making model requests. `.github/workflows/ci.yml` is configured to check both entries as well. Neither uses a machine-specific Pi installation path. CI uses the current host package as a compatibility smoke; it is not a promise of compatibility with every host release or Pi Web combination. Record the host version when reporting results. GitHub CI results must be checked in the repository; they are not established by these instructions.

### Package and install a local candidate

Build explicitly before packing without lifecycle scripts:

```powershell
npm run build
npm run build:native
npm pack --ignore-scripts --dry-run
npm pack --ignore-scripts
pi install "npm:pi-windows-system-proxy@file:/path/to/pi-windows-system-proxy-0.2.0.tgz"
```

Replace the tarball placeholder with the actual absolute path. Pi's npm package-manager source syntax has been verified for local tarballs: it installs a standard npm-managed copy and registers the package, rather than loading a live development path. This needs no npm registry publication. Plain `npm install <tarball>` does not itself register the extension with Pi.

For live-checkout development, use `pi install <absolute-path-to-checkout>` and rebuild after source changes. Fully restart the backend after an upgrade; `/reload` is not guaranteed to replace process-level state. **A backend that has already loaded 0.1.x must be fully restarted to activate the 0.2.0 startup fix.**

## Behavior and regression expectations

Preserve event-driven behavior: no periodic registry polling, health probes, or automatic retry loop. Keep explicit environment/httpProxy precedence, ownership checks, and managed-dispatcher-only fail-closed boundaries. Do not advertise control of independent tools, workers, existing subprocesses, or existing WebSocket connections.

Session startup awaits `manager.ready`; initial requests use a bounded queue with cancellation support. Changes must preserve immediate-first-request behavior, initialization-failure handling, queue bounds, cancellation, and shutdown behavior. Pending initialization must never open a silent direct-access path. Keep timeout and invalid-configuration failures closed for managed non-loopback requests.

Use synthetic endpoints and temporary test data. Do not commit credentials, model keys, proxy settings, personal paths/usernames, private server/subnet details, knowledge-base locations, local backups, or complete host settings. Before sharing logs or status output, redact proxy endpoints and sensitive host configuration. For vulnerabilities follow [SECURITY.md](SECURITY.md), not public issues.

## Release review checklist

1. Review test results and deployment-specific acceptance. For 0.2.0, retain the documented distinction between 35 passing isolated tests and incomplete real Pi/Pi Web end-to-end/long-running coverage. Exercise a real cold-start first model request, streaming, and relevant third-party tools; record the host versions and remaining gaps.
2. Check that version/lockfile/runtime status text agree, MIT metadata is correct, the package is publishable, repository URLs are public, and `pi.extensions` points to `./dist/index.js`.
3. Rebuild and review the full compiled runtime, not just its entry. Include `bin/ProxyWatch.exe`, `native/ProxyWatch.cs`, license, and documentation. Commit prebuilt `dist` and `bin` in the release tag so Git installation needs no build step. Review source/artifact consistency; do not use byte equality as the sole native-build check.
4. Run Windows Node 24 CI, all native/smoke checks, and the actual Pi loader smoke for the compiled entry. Inspect `npm pack --ignore-scripts --dry-run` and the actual packed contents. Verify the exact candidate ref and tarball install in a clean environment, including Pi registration and a full backend restart.
5. Review all tracked files and package contents for private data. Check ownership, public repository settings, license, and GitHub private vulnerability reporting. Publish the reviewed `v0.2.0` Git tag/release manually; no workflow pushes tags or creates a release automatically. Git installation can be provided before any npm registry publication.
6. Keep `RELEASE_APPROVED` unset/false until explicit npm release approval. Scope any `true` approval to the intended release and clear it afterwards. A manual workflow run with `dry_run: true` (default) never publishes; `dry_run: false` still cannot publish unless `RELEASE_APPROVED=true`. Select a reviewed release ref in the workflow UI.
7. Before live npm publication, configure npm-side authentication. The workflow optionally supports **GitHub OIDC trusted publishing**: configure npm's trusted publisher for owner `hexsum`, repository `pi-windows-system-proxy`, workflow file `npm-publish.yml`, and any environment binding if deliberately added. Granting `id-token: write` alone is insufficient. A new package may require a separately authorized initial creation/publication step supported by npm before trusted publishing can be configured. If no trusted publisher is configured, do not run live publication. Do not add secret tokens to this repository or workflow.
8. Run `.github/workflows/npm-publish.yml` manually in dry-run mode first. It runs reusable Windows CI, checks release metadata and tracked artifacts, verifies the packed file list, and uploads a candidate tarball. That Actions artifact is not an npm publication or a GitHub Release. The optional live job publishes the same validated tarball through OIDC with provenance; tag pushes never trigger it.
9. Confirm npm actually serves version 0.2.0 before changing either README to say the npm registry install command is available. Do not add availability badges or download claims before they exist. Confirm packaging, OIDC permissions, and workflow results in the actual repository environment rather than assuming local tests validate them.
