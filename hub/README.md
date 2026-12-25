# Strands Fleet hub in Go

One binary that receives OpenTelemetry records from Strands Box, publishes policy revisions and serves the
UI. It answers the same routes and writes the same `data/` files as the TypeScript hub in `server/`, so the
UI, the simulator and `npm run box` work with either one.

This port follows the API of commit `2df6245`. It does not know the allowed hosts, routes, denials, rule hits
and attack demo that came later. Do not point it at a `data` directory from a newer hub: its next revision
would drop the allowed hosts.

## Build and run

You need Go 1.27 and Node 24. From the repository root:

```bash
make -C hub build
./hub/bin/hub
```

Open http://localhost:4318. To see simulated boxes, run `npm run sim` in a second terminal.

`go build` without the `ui` tag gives a hub without the web app. Use it with `npm run web`.

## Settings

Each setting is a flag or an environment variable. A flag wins.

| Flag | Variable | Default | Meaning |
| --- | --- | --- | --- |
| `-telemetry` | `HUB_TELEMETRY_ADDR` | `127.0.0.1:4318` | Listen address for `/v1/*` |
| `-control` | `HUB_CONTROL_ADDR` | `127.0.0.1:4318` | Listen address for `/api/*` and the UI |
| `-data` | `HUB_DATA` | `data` | Directory for policy revisions and box status |
| `-base-policy` | `HUB_BASE_POLICY` | built in | Dogwood file for the first revision |
| `-read-only` | `HUB_READ_ONLY` | `false` | Refuse policy changes |

`HUB_HOST` and `HUB_PORT` set both addresses at once.

Do not run two hubs on one `data` directory.

## Keep agents away from the policy API

The hub has no login. An agent that reaches `/api/unblock` can lift its own restrictions. When boxes run on
other machines, give telemetry its own address and keep control on loopback:

```bash
./hub/bin/hub -telemetry 0.0.0.0:4318 -control 127.0.0.1:4319
```

The telemetry address then serves nothing but `/v1/*`. The simulator and `npm run box` need both on one
address.

The API accepts only a loopback `Host` and `Origin`. This stops web pages, not programs, so it is no
replacement for a private address. Read-only mode refuses `/api/block`, `/api/unblock` and `/api/policy`. It
still accepts box names and refusal reports, because those do not change the policy.

## Container

```bash
docker build -t strands-fleet .
docker run -p 4318:4318 -p 127.0.0.1:4319:4319 -v strands-fleet:/data strands-fleet
```

Open http://localhost:4319. Other containers on the same Docker network can reach port 4319. Put the hub on
its own network, or set `HUB_READ_ONLY=true`.

## Policy sources

`policy.Source` in `internal/policy/policy.go` is the only thing the hub knows about policy storage.
`FileStore` is the one implementation. A Kubernetes source for `BoxPolicy` is not written, because no
`BoxPolicy` schema is published yet.

## Differences from the TypeScript hub

- Two block requests at the same time both take effect.
- A body that is too large after gzip gets 413, and a body that is not gzip gets 400.
- A new stream does not get the same decision twice, in its snapshot and in its first delta.
- `revisions.json` is replaced as a whole, so a crash cannot leave half a file.
- The hub remembers at most 4,000 box names.
