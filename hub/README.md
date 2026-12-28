# Strands Fleet hub in Go

One binary that receives OpenTelemetry records from Strands Box, publishes policy revisions and serves the
UI. It answers the same routes and writes the same `data/` files as the TypeScript hub in `server/`, so the
UI, the simulator and the scripts work with either one.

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
| `-simulator` | `HUB_SIMULATOR` | none, `/box-policy-simulate` in the image | Program that tests a policy draft, such as [`simulator/run.sh`](../docs/policy-changes.md) |
| `-read-only` | `HUB_READ_ONLY` | `false` | Refuse policy changes |
| `-box-policy` | `HUB_BOX_POLICY` | none | Name of the `BoxPolicy` that carries the policy to the Box Operator. The hub must run in a pod |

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
replacement for a private address. Read-only mode refuses every policy change. It
still accepts box names, refusal reports, attack copies and way-in tests, because those do not change the policy.

The hub has no access to a cluster and calls no model. For an attack copy, it asks the connected `npm run copies`. For a
way-in test, it asks the connected `npm run way-in`.

## Container

```bash
docker build -t strands-fleet .
docker run -p 4318:4318 -p 127.0.0.1:4319:4319 -v strands-fleet:/data strands-fleet
```

The image includes the simulator of **Test a policy**. If the root file system is read-only, give it a writable `/tmp`.

Open http://localhost:4319. Other containers on the same Docker network can reach port 4319. Put the hub on
its own network, or set `HUB_READ_ONLY=true`.

## Policy sources

`policy.Source` in `internal/policy/policy.go` is the only thing the hub knows about policy storage.
`FileStore` keeps the revisions. `BoxPolicySource` wraps it for a cluster that runs the Box Operator: with
`-box-policy <name>` the hub also writes the newest revision to the `BoxPolicy` of that name
(`box.strandsagents.com/v1alpha1`), with the service account of its pod. The operator loads the policy into each
running box that names it. See [`examples/box-operator`](../examples/box-operator/README.md).

With the same setting, `GuardStore` gives a rule to some boxes only. `POST /api/guards` takes the ID and the text of
a known rule, with the `boxes` (`namespace` and `name`) and the `namespaces` that get it. The hub writes them to the
guards `<name>-<rule>-boxes` and `<name>-<rule>-namespaces` (`v1alpha2`), keeps them in `guards.json`, and deletes a
guard that reaches nothing. The fleet policy does not change.

The Box Operator owns the policy file of each box. With the same setting, the hub reads that file from the ConfigMap
`<agent>-box` every 10 seconds, and judges each box by it. So a box that has a guard of another tool, or that names
another policy, counts as enforced when it loaded its file.

In the same step the hub lists every `BoxPolicy` and every `BoxReport`. The page shows each policy with the agents
that loaded it, as the operator reports them. A policy that the field manager `strands-fleet` wrote is one of Fleet.

## Network evidence

Box says what it decided. Box Sensor, which runs on each Kubernetes node, says what happened on the network. It
sends its records to the same `/v1/logs`, and the hub compares the two:

| Finding | Meaning |
| --- | --- |
| `after_denial` | Box denied a request, and its connection still sent data |
| `direct` | A process other than Box made a connection |
| `blocked_host` | A box sent data to a host that the newest revision blocks |
| `unrecorded` | Box sent data, and no decision explains it, or the box reports nothing at all |

Each denial also counts how often a healthy sensor saw no data leave.

- **Pod:** Box does not report its pod. The hub links a box to a container when that container alone has a matching
  connection for three calls. Until then, only `direct` and `unrecorded` work for that pod.
- **Telemetry:** the hub knows the connections that bring it telemetry by their address. When address translation hides
  that address, or when Box also sends telemetry elsewhere, those connections appear as `unrecorded`.
- **Match:** a connection belongs to a decision when the same process opened it within 50 ms after the decision. When
  two calls overlap, the hub marks both as unclear and reports nothing.
- **Memory:** the hub keeps closed connections and decisions for 10 minutes, and at most 50,000 connections. Above that
  limit, it reports the sensor as faulty. A hub restart clears the findings.
- **Trust:** the hub refuses sensor records that an agent sent through Box. Like all telemetry here, other senders are
  not authenticated.

## Differences from the TypeScript hub

- Two block requests at the same time both take effect.
- A body that is too large after gzip gets 413, and a body that is not gzip gets 400.
- A new stream does not get the same decision twice, in its snapshot and in its first delta.
- `revisions.json` is replaced as a whole, so a crash cannot leave half a file.
- The hub remembers at most 4,000 box names.
