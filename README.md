<div align="center">
  <img src="public/logo.svg" width="104" alt="">
  <h1>Strands Fleet</h1>
  <p><strong>See what every AI agent in a sandbox calls, and what its policy denies.</strong></p>
  <p>
    <a href="https://github.com/boxfleet/fleet/actions/workflows/test.yml"><img src="https://img.shields.io/github/actions/workflow/status/boxfleet/fleet/test.yml?branch=main&label=tests" alt="Tests"></a>
    <a href="LICENSE"><img src="https://img.shields.io/github/license/boxfleet/fleet" alt="Apache-2.0 license"></a>
  </p>
  <p>
    <a href="#quick-start">Quick start</a> ·
    <a href="docs/features.md">Features</a> ·
    <a href="docs/run-real-boxes.md">Real boxes</a> ·
    <a href="docs/attack-a-copy.md">Attack tests</a> ·
    <a href="CONTRIBUTING.md">Contributing</a>
  </p>
</div>

Fleet is a live view of your [Strands Box](https://github.com/strands-agents/box) sandboxes: what each agent
calls, what its policy denies, and which boxes have loaded the current policy. It needs no operator. Boxes
send their OpenTelemetry records straight to the hub.

![Traffic on the live map. Then an attack gets through the policy of a copied agent, and a draft rule closes the gap](docs/images/demo.gif)

The recording shows [real boxes on Kubernetes](docs/run-real-boxes.md#run-real-boxes-on-kubernetes). It is cut and
sped up in places. The screenshots show the simulated boxes that `npm run demo` starts, except those of Attack paths
and Policy, which show real boxes. The recording and the picture of Attack paths are from when Fleet had eight attacks.

## What you can do

| Tab | Use it to |
| --- | --- |
| Live | Watch traffic on the map or in 3D. Click boxes and apps to focus on them, or filter by team and by denied traffic. The filter is in the URL, so you can share the view |
| Blocked | See what the policy denies, one row for each box, target and rule, with a count and a 15-minute trend. Actions that log-only mode let through come first |
| Observed | See where the network differs from what Box reports. Needs the [Go hub](hub/README.md) and Box Sensor |
| Attack paths | See which of 18 attacks would get through each agent's policy. Attack a copy of an agent to test it, then close a gap with a draft rule |
| Fleet | See the status of each box and how many attacks get through |
| Policy | Read what agents can reach in plain words and how much they use it, or read the source with highlighting. While you edit, the page lists the hosts and attacks that the draft changes |
| Test a policy | See which calls of your agents a new policy would stop, [before you publish it](#test-a-policy-before-you-publish-it). Needs the Go hub |

![Boxes on the left, apps on the right, and the policy between them](docs/images/live-map.webp)

| | |
| --- | --- |
| **3D.** Each box is inside the shield of its policy.<br>![Twelve boxes in 3D, each inside the shield of its policy, with calls that travel to the apps](docs/images/fleet-3d.webp) | **Attack paths.** A real attack on a copy of the agent, and the gap that it used.<br>![A hijacked copy of an agent inside a pod. The attack goes through a gap in the layer around it](docs/images/attack-paths.webp) |
| **Preview a block.** Who loses access, before you publish.<br>![Two boxes that a block of Dropbox would stop](docs/images/block-preview.webp) | **Simulate an attack.** The shield stops an npm upload.<br>![The camera close to one box while its shield stops a call](docs/images/attack-story.webp) |
| **Blocked.** What the policy denies, and why.<br>![Denied calls in three groups](docs/images/blocked.webp) | **Policy.** What agents can reach, in plain words.<br>![Apps that the policy permits, and the rollout for each box](docs/images/policy.webp) |

[Features](docs/features.md) says more about them, about the attack simulation and about Box Sensor.

## Quick start

You need Node 24. This starts Fleet with twelve simulated boxes, so there is something to see at once:

```bash
git clone https://github.com/boxfleet/fleet.git
cd fleet
npm install
npm run demo
```

Open http://localhost:5188. The boxes send records in Box's format, and the UI marks them as simulated. The demo keeps
its policy and its status in `data/demo/`, apart from those of your real boxes.

For your own boxes, stop the demo, because both use the same ports, and run `npm run dev`. The page then shows the boxes
that report to the hub, and nothing else. To see one, [run a real box](docs/run-real-boxes.md#run-a-real-box),
[run a few on Kubernetes](docs/run-real-boxes.md#run-real-boxes-on-kubernetes) or
[connect your own](#connect-your-own-box). `npm run dev` starts two processes:

| Process | What it does |
| --- | --- |
| `hub` | Receives OTLP on `127.0.0.1:4318`, keeps the fleet state in memory, stores policy revisions and box status in `data/` |
| `web` | The Vite dev server |

> [!WARNING]
> The hub has no login. By default it listens on your own machine only. Do not set `HUB_HOST` to a public address:
> a person who reaches the hub can see the traffic and change the policy.

## Connect your own box

Add a telemetry target to `box.toml`:

```toml
[telemetry.fleet]
kind        = "otlp"
destination = "http://127.0.0.1:4318"
headers     = { x-fleet-box = "checkout", x-fleet-group = "Payments", x-fleet-agent = "codex" }
```

Box v0.4.1 reports a generated ID such as `box-91c423705e97f68e`, not the `name` in `box.toml`. The headers
give the hub a name, a group and an agent type. `POST /api/profiles` does the same.

Point the box's policy at the current `.dw` file in `data/`. A box loads a new policy the next time it starts.

## Test a policy before you publish it

What would a new policy break? **Test a policy** takes the calls that your agents already made, and lets the new policy
decide each of them again. Switch an app off, and see which agents lose it. No call is sent, and no box changes until
you publish. The verdicts come from the policy engine of Box itself.

This needs the Go hub. See [Draft and test a policy change](docs/policy-changes.md).

![Recorded calls fly from the agents through the new policy, which stops the calls to Dropbox](docs/images/policy-replay.webp)

## What the statuses mean

| Status | Meaning |
| --- | --- |
| Enforced | The box reported that it loaded the current policy |
| Pending | The box still runs an earlier policy |
| Refused | The box could not load the current policy |
| Log only | The box records denials but does not stop them |
| Silent | No record for 90 seconds. Box sends no heartbeat, so an idle box looks the same as a lost one |

"Enforced" rests on what the box reports. Newer Box code reports a SHA-256 of the policy. Box v0.4.1 reports
only the file name, so the hub gives every revision a unique file name, and the UI shows which proof it has.

A box reports its policy only when it starts. The hub therefore saves the status of real boxes in
`data/status.json` every second, and a hub restart does not lose it. A restart does clear the recent decisions
and the call counts per destination. The hub forgets a box after 24 hours without a record.

## Limits

- The page reads the common part of Dogwood. It names the rules that it cannot read and leaves them out of the
  summary. The hub does not validate a policy, and only a box decides whether it loads.
- The trends cover 15 minutes, and a hub restart clears them.
- Each tab of the browser keeps one connection open. A browser allows about six for one address, so a seventh tab waits.
- Box does not resend failed exports, so counts can be low.
- The hub has no authentication. It binds to loopback and rejects other Host and Origin values.
- Any local process can send records with any box name, so the names and counts are not proof of identity.
- Tested with Box v0.4.1 on macOS, and in pods on a local kind cluster (arm64), also with the Box Operator. Not tested on
  Linux outside a cluster.

## Develop

```bash
npm test
```

`tests/fixtures/box-format-*.json` hold the record names and attributes taken from Box source. To pin another
version, run `npx tsx scripts/pin-box-format.ts <git ref>`.

`tests/fixtures/real-box-v0.4.1.jsonl` holds what a real Box v0.4.1 sent for five `curl` requests.

The hub and the simulator have their own tests: `make -C hub test` and `make -C simulator test`.

## Related projects

| Project | What it does |
| --- | --- |
| [Strands Box Operator](https://github.com/boxfleet/strands-box-operator) | Runs each agent in a Strands Box on Kubernetes and changes its policy while it runs. |
| **Strands Fleet** (this one) | Shows live what each agent calls and what its policy denies. |
| [Box Sensor](https://github.com/boxfleet/sensor) | Sees each TCP connection of a box in the kernel, also one that goes around Box. |
| [boxtester](https://github.com/boxtester-dev/boxtester) | Tests your sandbox settings on your machine and in CI. |

## Third-party files

- `public/logos`: [SVGL](https://github.com/pheralb/svgl) (MIT) and [Simple Icons](https://simpleicons.org)
  (CC0). The logos are trademarks of their owners.
- `proto/opentelemetry`: [opentelemetry-proto](https://github.com/open-telemetry/opentelemetry-proto) v1.7.0
  (Apache-2.0).

## License

[Apache-2.0](LICENSE). This project is not part of Strands Box and has no link to its maintainers.
