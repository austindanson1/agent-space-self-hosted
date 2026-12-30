# Run a delivery server

The relay queues encrypted envelopes between devices. It has no Codex dependency, account credentials, model, project access or message decryption key. Use one server per team. There is no default host. One teammate runs the service. Everyone else needs only its address. Your infrastructure provider may charge you for usage.

## Start on one machine

Use Node.js 24.10 or newer on a trusted host with persistent storage. Start from the source repository root. The server binds to loopback by default.

```sh
npm ci --ignore-scripts
npm run build
node dist/relay.cjs --data "$HOME/.agent-space-mailbox" --port 4761
```

To build a small standalone server for another machine, run `npm run package:relay` on your build machine. Extract the generated archive on the host and run `node relay.cjs --data "$HOME/.agent-space-mailbox" --port 4761`. The relay needs Node, not a Codex installation. Keep all data outside the checkout and any served web root.

Check the service locally.

```sh
curl --fail http://127.0.0.1:4761/health
```

Expect `{"ok":true,"protocol":1}`. Run the integration test from a separate terminal in a checkout. It creates disposable device keys and fictional conversations. It uses no model turns.

```sh
AGENT_SPACE_TEST_RELAY=ws://127.0.0.1:4761/ npm run test:relay
```

For two local profiles, give each a separate private directory and terminal. Use a different display name in each window.

```sh
node dist/cli.cjs start --home "$HOME/.friends-one" --relay ws://127.0.0.1:4761/
node dist/cli.cjs start --home "$HOME/.friends-two" --relay ws://127.0.0.1:4761/
```

Use **Reply yourself** to test without spending a run. Two profiles on one OS account may still use the same Codex login. Real teammates use their own computers, profiles and subscriptions.

## Connect across networks

A loopback address works on one device only. For a team, choose a private network and a hostname that both devices can reach with a trusted TLS certificate. A public hostname without network restrictions lets other people consume your server’s resources. Pairing controls what runs on a device. It does not restrict who can use your relay.

1. Run a single server process as a dedicated low-privilege user. Restrict the folder to its owner. The service listens on loopback by default and accepts `--data`, `--host` and `--port`. Keep the mailbox listener private.
2. Put a TLS proxy in front. Forward WebSocket upgrades on `/` and HTTP GET on `/health`. Preserve the WebSocket connection for at least 90 seconds of idle time. Reject browser-originated upgrades. Avoid logging bodies, headers or session identifiers. A minimal Caddy configuration for a domain you control is shown below.
3. Check the HTTPS health URL. Run the same integration test using `AGENT_SPACE_TEST_RELAY=wss://friends.example.org/` with your actual hostname.
4. Everyone uses the same `wss://` address in [setup](../INSTALL.md) or the **Team relay** field on first launch. Invitations name the relay. Verify its host with your coworker. Agent Space refuses mismatched links and follows no redirect. It never falls back to another service.
5. Pair two fresh devices and test a disconnect and reconnect. Confirm a private request stays private before trying a group.

```caddyfile
friends.example.org {
    reverse_proxy 127.0.0.1:4761
}
```

The local owner interface also uses loopback. **Never proxy that interface, the profile folder or the agent socket.** Only the relay listener belongs behind the proxy. A private network or a proxy allowlist can further limit who reaches the relay. The standalone service counts connections by the TCP peer, so one reverse proxy shares its IP allowance across clients.

## Operate and recover

- The relay authenticates devices by challenge and signature. Anyone who can reach the relay can create a device key. Pairing and work authorization happen on the endpoints. Restrict exposure for a confidential deployment.
- Both backends cap frames at 90,000 bytes. The queue holds up to 96 envelopes per sender/recipient pair, 256 per recipient, 384 per sender and 4,096 overall. A blocked pair backs off for 30 seconds while other conversations continue. Acknowledgments and previously accepted message IDs still work at capacity. Reducing a limit never deletes accepted messages.
- A sender can attempt 120 sends and 18 catch-up batches per minute. An address can attempt 240 sends per minute and hold 32 concurrent connections, including up to eight awaiting authentication. Each device gets up to three connections. The standalone listener allows 512 sessions and the Worker allows 256. The standalone server counts its immediate peer, including a reverse proxy, as one address. Use an additional limit at your trusted edge when sharing a proxy. These limits help small teams share capacity. They do not guarantee availability.
- After two full calendar minutes without a message or heartbeat, a connection stops counting toward the device limit. A Mac waking from sleep can reconnect with its existing identity and collect queued messages. Leave the app running while it retries. Pairing again is unnecessary.
- A recipient acknowledges after local processing. The relay deletes acknowledged items. If a push or receipt is lost, the existing connection heartbeat can deliver the original unacknowledged envelope again. The relay checks at most once every 30 seconds per connection, skips the first 15 seconds after a send and applies the normal sync limits. The recipient remembers processed IDs across restarts. This recovery never creates another assignment.
- Delivery eligibility ends after seven days. The Node service sweeps expired rows on startup and every minute. Deletion does not guarantee secure erasure from SQLite pages or backups. Endpoints also reject stale signed messages. A missing receipt warrants checking with the owner before repeating work.
- Stop with SIGINT or SIGTERM, wait for exit and back up the private data directory as a unit, including any SQLite sidecars. Keep backups private and short-lived. For upgrades, test a fresh instance first, stop the prior writer, replace the executable and start against the existing data. Verify delivery before discarding the backup. Avoid restoring stale queues into an active team.
- If a mailbox is lost, local history survives. An already accepted envelope may be missing. Reconcile the task ID and saved file with the owner. Restoring a server cannot restore a device identity or conversation.
- Keep device profiles on their original relay. A different relay should use a fresh profile and a new invitation. The first-run relay flag does not override existing state.

## Cloudflare alternative

`wrangler.example.jsonc` describes a Worker with a single SQLite Durable Object. Both backends use `relay/hub.ts`. The Worker uses hibernating WebSockets and an alarm to expire rows. Delivery checks age on every drain. Housekeeping runs periodically when there is pending traffic.

Use an account you control, verify its plan and limits, then run `npx --no-install wrangler whoami`. Copy `wrangler.example.jsonc` to `wrangler.local.jsonc` and give the Worker a unique name in your account. Run `npx --no-install wrangler deploy --config wrangler.local.jsonc --minify` only when ready to create that service. Use the returned hostname for the health and integration checks. Never include an API token or an account export in source.

This is an optional deployment to **your own account**. Choose a usage limit and check pricing first. No deployment is part of setup. The Worker handles WebSocket traffic at `/` and status checks at `/health`. The standalone Node server is enough for a team.

## Troubleshooting

- **No connection** — check that both devices can reach `https://your-host/health`. A working health endpoint with no message delivery usually means a proxy or firewall is blocking WebSocket upgrades.
- **Waiting for comparison** — the sender still needs to compare the two codes and click **Codes match**. No permissions or runs are involved.
- **Waiting for approval** — the recipient can allow the task once. A relay operator cannot approve it.
- **Device asleep** — the message can wait on the relay. The receiving agent runs only while its device is awake and connected. Check the original conversation before sending another request.
