# Security policy

## Release and support status

0.2.0 is the initial public preview; GitHub repository/tag publication is in progress and npm has not been published. Its startup-race fix has passed isolated regression tests, not comprehensive real Pi/Pi Web end-to-end or long-running acceptance. Version 0.1.0 was a private prototype, not a supported public release. After publication, fixes will target the latest public release; older versions may require upgrading. A backend that has already loaded 0.1.x must be fully restarted to activate the 0.2.0 fix.

## Private disclosure

Use GitHub's private vulnerability reporting / Security Advisory feature:

https://github.com/hexsum/pi-windows-system-proxy/security/advisories/new

The repository must first exist and maintainers must enable private vulnerability reporting. If the private reporting form is not available, do not post vulnerability details in a public issue; wait for that channel to be enabled. There is no private security email address for this project. No response-time guarantee or bug bounty is offered.

Include the affected version/commit, Windows/Node/Pi host versions, a minimal reproduction using synthetic endpoints, expected vs. actual behavior, and the security impact. Redact credentials, model keys, proxy endpoints, personal paths/usernames, private network details, and complete host settings. Do not include real private traffic or data from other people. Coordinate any public disclosure through the advisory.

## Security boundaries

- The extension follows current-user static HTTP(S) proxy settings; it does not change Windows settings or system routes and is not a firewall, VPN, sandbox, or system-wide kill switch.
- PAC/WPAD and other unsupported configurations are rejected, not interpreted or silently bypassed. New non-loopback requests through the **managed dispatcher** fail closed on initialization failure/timeout, invalid configuration, or helper failure. Loopback remains directly accessible.
- In 0.2.0, session startup awaits `manager.ready`; requests during initialization use a bounded queue with cancellation support, without a silent direct-access window. The startup fix has passed isolated regressions for immediate first requests, initialization failure, queue bounds, and cancellation. These do not establish coverage of every host or external networking stack.
- Independent tools, explicit third-party dispatchers, custom HTTP stacks, raw sockets, workers, existing subprocesses, and existing WebSocket/streaming connections are outside the coverage guarantee. Child environment settings can remain stale after a failure. `NO_PROXY` semantics vary across tools.
- Explicit HTTP proxy environment variables and host `httpProxy` settings take priority. Other global-dispatcher owners are not forcibly overridden. A proxy being disabled does not disable TUN/VPN/system routing.
- The native .NET Framework helper reads system proxy settings and waits for registry notifications. Tests may write and clean up isolated temporary registry keys, not the actual system proxy key. Validate native source and prebuilt binaries as part of release review.

## Privacy

No telemetry and no automatic external transmission of proxy settings. The extension does not persist proxy settings, request contents, or accounts to log files. Normal application requests still go out over the configured route. Status output and user-shared diagnostics may reveal endpoints; redact them. These statements are not a guarantee about the host, proxy operator, model provider, or third-party tools.

Initial testing was isolated; not all Pi/Pi Web combinations have completed long-running end-to-end validation. Review the README limitations before relying on this extension in a sensitive environment.
