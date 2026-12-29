# Syntax alert relay

The relay is not deployed. Local chat access works without it. It forwards encrypted
alerts and withdrawals to Apple Push Notification service (APNs).

## Start

Use Node 22.18 or later. Run `node apps/relay/main.mts` from the repository root.
The listener binds to loopback. Check it with `GET /healthz`.

Set these names in the service manager. Keep the signing key and grant keys on the
relay host. Keep all values out of the repository.

- `APNS_PRIVATE_KEY` signs requests to Apple.
- `APNS_KEY_ID` and `APNS_TEAM_ID` identify the signing key and team.
- `APNS_TOPIC` identifies the host app.
- `GRANT_KEYS` seals and opens grants. During rotation put the new key first and
  keep the previous key until all grants it issued have expired.
- `PORT` selects the local port.
- `TRUSTED_PROXIES` identifies proxies that append the verified peer address.
  Leave it unset for direct requests.

On the computer running Syntax, `HARNESS_PUSH_RELAY_URL` selects the relay origin.

## Privacy and operation

Put an HTTPS proxy in front. **The proxy must not keep network addresses in its logs.**
Disable access logs, tracing, request capture and HTTP debugging there and on the relay.
Apply rate limits at the edge. The listener reads forwarded addresses from right to
left and stops at the first untrusted peer.

Registration returns a sealed grant to the device by silent push. A grant lasts 14 days.
The computer sends the grant with each encrypted alert. The relay has no device
database or delivery queue. It keeps temporary rate counters and APNs connections
in memory. It sees network addresses, device tokens, environment, times, size classes,
repeated chat tags and whether a request withdraws an alert. It cannot read the chat
title or message. Removing a phone stops future sends from that computer.
