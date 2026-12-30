# Contributing

Please open a small pull request with a reproducible test. Use fictional projects, messages and identities in examples and tests. Report sensitive findings privately as described in [SECURITY.md](SECURITY.md).

## Local development

Use Node.js 24.10+ and npm. Run `npm ci --ignore-scripts`, then `npm run check`. Rebuild with `npm run build` before starting the CLI or loading a local marketplace. Run `npm run demo` to exercise the interface without a Codex login or public relay. The generated plugin bridge, notices, databases and packages are intentionally ignored.

Tests create sample projects inside the system temporary directory. If you override `TMPDIR`, use a writable directory outside hidden folders and the source checkout. Project discovery intentionally skips hidden paths.

Format TypeScript, TSX, CSS and scripts with the pinned Prettier. Use `xcrun swift-format format --in-place macos/*.swift tests/ApprovalNotificationTests.swift` on the native shell. Run `npm run mac` on macOS for changes to packaging, menus or the bridge. Run `npm run test:notifications` for changes to approval handling. Use a separate profile for tests. Do not change a developer’s main account or activate tools without their approval.

Run `npm run test:background` for changes to login, wake or the menu bar. On a signed-in Mac, set `AGENT_SPACE_LOGIN_BUILD` to the absolute path of the local app from `npm run mac` to include the Launch Services test. It uses a disposable copy, a temporary profile in Application Support and a loopback relay. It never registers a login item or contacts Codex.

## Review expectations

- Keep authority on the owner’s device. Add negative tests for a different sender, group, target, action, profile and expired or revoked permission.
- Model new tasks separately from ordinary messages. Demonstrate that duplicate deliveries, timeouts, reconnects and interrupted saves cannot spend a second run or blindly repeat a change.
- Treat plugin output and human text as untrusted. Keep private snapshots out of the relay, plugin, exceptions, telemetry and fixtures.
- Exercise changes to the wire protocol across both backends. Provide a migration or new protocol version for changes incompatible with existing clients.
- For interface changes, check a full window, compact window, keyboard controls and high-content cases. Keep sender, action, audience and destination visible before approval.
- Include the changed behavior, test evidence, remaining limitations and a recovery path in the review. Mention any real-model use explicitly. No public service or paid account is required for the normal suite.

See [architecture](docs/architecture.md) for the implementation map and [acceptance](docs/acceptance.md) for end-to-end checks.
