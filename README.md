# Strands Fleet

A live view of a fleet of [Strands Box](https://github.com/strands-agents/box) sandboxes: what each agent
calls, what its policy denies, and which boxes have loaded the current policy. It needs no operator. Boxes
send their OpenTelemetry records straight to the hub.

![Twelve boxes in 3D, each inside the shield of its policy, with calls that travel to the apps](docs/images/fleet-3d.webp)

The screenshots show the simulated boxes that `npm run demo` starts.

## Run

```bash
npm install
npm run dev
```

Open http://localhost:5188. The page shows the boxes that report to the hub, and nothing else. To see one,
[run a real box](#run-a-real-box), [run a few on Kubernetes](#run-real-boxes-on-kubernetes) or
[connect your own](#connect-your-own-box). `npm run dev` starts two processes:

| Process | What it does |
| --- | --- |
| `hub` | Receives OTLP on `127.0.0.1:4318`, keeps the fleet state in memory, stores policy revisions and box status in `data/` |
| `web` | The Vite dev server |

`npm run demo` adds twelve simulated boxes, which send records in Box's format. The UI marks them as simulated. The
demo keeps its policy and its status in `data/demo/`, apart from those of your real boxes. Stop `npm run dev` first,
because both use the same ports.

> [!WARNING]
> The hub has no login. By default it listens on your own machine only. Do not set `HUB_HOST` to a public address:
> a person who reaches the hub can see the traffic and change the policy.

## What you can do

| Tab | Use it to |
| --- | --- |
| Live | Watch traffic on the map or in 3D. Click boxes and apps to focus on them, or filter by team and by denied traffic. The filter is in the URL, so you can share the view |
| Blocked | See what the policy denies, one row for each box, target and rule, with a count and a 15-minute trend. Actions that log-only mode let through come first |
| Observed | See where the network differs from what Box reports. Needs the [Go hub](hub/README.md) and Box Sensor |
| Attack paths | See which boxes need attention, which apps the policy allows for work, and what it stops. Each result is a prediction from the policy that the box loaded |
| Fleet | See the status of each box and its number of paths to check |
| Policy | Read what agents can reach in plain words, or the source with highlighting. While you edit, the page lists the hosts and attack paths that the draft changes |

| | |
| --- | --- |
| **Live map.** Every call goes through the policy line in the middle.<br>![Boxes on the left, apps on the right, and the policy between them](docs/images/live-map.webp) | **Attack paths.** What needs attention, apart from what agents need for work.<br>![A table of attack paths and boxes, in groups: needs attention and allowed for work](docs/images/attack-paths.webp) |
| **Preview a block.** Who loses access, before you publish.<br>![Two boxes that a block of Dropbox would stop](docs/images/block-preview.webp) | **Simulate an attack.** The shield stops an npm upload.<br>![The camera close to one box while its shield stops a call](docs/images/attack-story.webp) |
| **Blocked.** What the policy denies, and why.<br>![Denied calls in three groups](docs/images/blocked.webp) | **Policy.** What agents can reach, in plain words.<br>![Apps that the policy permits, and the rollout for each box](docs/images/policy.webp) |

- **Preview a block.** The details of an app show how many recent calls a block would have stopped, and in which
  boxes, before you publish it.
- **Close an attack path.** The Attack paths tab shows how much each allowed app is used, so you can block the ones
  that no agent needs.
  After you publish, each box closes its path only when it reports the new policy.
- **Allow a host.** The details of a denied app offer a rule for the exact host.
- **Follow a block.** The details of a blocked app show which boxes loaded the block. With a sensor, they
  also show which boxes still send data, and those boxes get an amber line on the map.
- **See what goes around Box.** A dashed red line on the map shows a tool that connects without Box.
- **Check a denial.** The Blocked tab shows whether a sensor saw data leave.
- **Watch a rollout.** In 3D, each shield opens when you publish and closes only when its box reports the new policy.
- **Simulate an attack.** Pick a box. Its agent reads a poisoned issue, then tries to read `.env` and to send data
  out. In 3D the camera follows the attack. Drag or press Esc to move the camera yourself. In the demo, the same attack
  then plays on a simulated box in the other mode (enforced or log-only), and the two results stand side by side.
- **Play the attack back.** Pause with the space bar, and step with the arrow keys. A replay shows the recorded
  results and does not attack the box again.

Each step of the attack waits for the record that the box sends, so a policy with a gap shows the gap. A step
without a record stays empty. Simulated boxes send no request.

Box Sensor is optional and is a separate project. It has no switch here: what it sees appears when the first sensor
reports to the Go hub. Until then, the Observed tab says that no sensor reports. Simulated boxes have no sensor, and
the 3D view does not show what a sensor saw.

## Run a real box

`npm run box` stands in for the Box Operator on one machine. It runs one real box, tests every new policy
revision in a separate box that does nothing, and restarts the real box only when the policy loads. When Box
refuses a policy, the real box keeps the last good one and the UI shows Box's error.

1. Download Box v0.4.1 for your platform from its [releases](https://github.com/strands-agents/box/releases),
   check the SHA-256, and unpack it so that the launcher is `.box/core/box`. Or pass `--box <path>`.
2. Start the app with `npm run dev`.
3. In a second terminal, run `npm run box`. Ctrl+C stops the box too.

The agent in `examples/curl-agent` sends anonymous GET requests to six public hosts, one every five seconds.
It uses no model and no credential. The example is written for macOS.

The agent also plays the demo attack when you pick its box. The runner gives it a home folder of its own in
`.box/run/<name>/home`, with a `.env` that holds no secret. The attack requests carry no data, but a request that the
policy permits does leave your machine.

- Box asks the policy about a file only when its own shell or Python reads it. A path that `[agent.filesystem]`
  grants is open to every other program, without a decision and without a record.
- Box refuses to start when the path of its run folder is too long. Use a short `--name` in a deep folder.

## Run real boxes on Kubernetes

`npm run boxes` runs four real boxes in pods on a local [kind](https://kind.sigs.k8s.io/) cluster. It stands in for the
Box Operator: each new policy becomes a rollout. An init container first loads the policy in a box that does nothing.
When Box refuses the policy, the old pod keeps its last good one, and the UI shows Box's error after a minute.

1. Get the Linux archive of Box v0.4.1 for the platform of your Docker host, check the SHA-256, and save it as
   `.box/linux/box.tar.gz`.
2. Start the app with `npm run dev`.
3. In a second terminal, run `npm run boxes`. It creates the kind cluster `strands-fleet`. To use a cluster that you
   have, pass its kind name: `npm run boxes -- --cluster my-cluster`.

- The pods need user namespaces and an unmasked `/proc`, so the cluster needs Kubernetes 1.33 or later.
- The pods run without privilege. They send telemetry to `host.docker.internal:4318`, which Docker Desktop provides.
- The agents send anonymous GET requests to public hosts, one every eight seconds. They use no model and no credential.
- These boxes do not play the demo attack yet.
- Ctrl+C stops the rollouts, but the pods stay. `npm run boxes:down` deletes the cluster `strands-fleet`. In a cluster
  of your own, delete the namespace `strands-fleet`.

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

## What an attack path means

| Result | Meaning |
| --- | --- |
| Not stopped | The policy denies the attempt, but the box runs in log-only mode, so it goes through |
| Check this | A rule permits the agent to take a secret or to publish a package. Make sure that it needs this |
| Allowed | A rule permits the agent to reach this site. That is normal when the agent needs it, but a hijacked agent can send data the same way |
| Stopped | A rule forbids the attempt, or no rule permits it |
| Unknown | The hub does not know the policy of the box, or a rule is not readable |

Every result is **predicted**. The page evaluates the policy with its own code, not with Box, and does not try the
path. The list of paths is in `src/shared/attack-paths.ts`. It does not cover every attack.

The hub cannot see what `box.toml`, the pod or the kernel allows, such as a direct file grant or a tool with
`contain_egress = false`. The tab lists these paths apart, so a box without a warning is not proven safe.

## Limits

- The page reads the common part of Dogwood. It names the rules that it cannot read and leaves them out of the
  summary. The hub does not validate a policy, and only a box decides whether it loads.
- The trends cover 15 minutes, and a hub restart clears them.
- Each tab of the browser keeps one connection open. A browser allows about six for one address, so a seventh tab waits.
- Box does not resend failed exports, so counts can be low.
- The hub has no authentication. It binds to loopback and rejects other Host and Origin values.
- Any local process can send records with any box name, so the names and counts are not proof of identity.
- Tested with one real box, v0.4.1 on macOS. Linux, Kubernetes and the Box Operator are not tested.

## Tests

```bash
npm test
```

`tests/fixtures/box-format-*.json` hold the record names and attributes taken from Box source. To pin another
version, run `npx tsx scripts/pin-box-format.ts <git ref>`.

`tests/fixtures/real-box-v0.4.1.jsonl` holds what a real Box v0.4.1 sent for five `curl` requests.

## Third-party files

- `public/logos`: [SVGL](https://github.com/pheralb/svgl) (MIT) and [Simple Icons](https://simpleicons.org)
  (CC0). The logos are trademarks of their owners.
- `proto/opentelemetry`: [opentelemetry-proto](https://github.com/open-telemetry/opentelemetry-proto) v1.7.0
  (Apache-2.0).

## License

[Apache-2.0](LICENSE). This project is not part of Strands Box and has no link to its maintainers.
