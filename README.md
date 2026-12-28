# <img src="public/logo.svg" alt="" width="36" align="top"> Strands Fleet

A live view of a fleet of [Strands Box](https://github.com/strands-agents/box) sandboxes: what each agent
calls, what its policy denies, and which boxes have loaded the current policy. It needs no operator. Boxes
send their OpenTelemetry records straight to the hub.

![Traffic on the live map. Then an attack gets through the policy of a copied agent, and a draft rule closes the gap](docs/images/demo.gif)

The recording shows [real boxes on Kubernetes](#run-real-boxes-on-kubernetes). It is cut and
sped up in places. The screenshots show the simulated boxes that `npm run demo` starts, except those of Attack paths
and Policy, which show real boxes.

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
| Attack paths | See which of 18 documented attacks would get through each agent's policy. Attack a copy of an agent to test it, then close a gap with a draft rule |
| Fleet | See the status of each box and how many attacks get through |
| Policy | Read what agents can reach in plain words and how much they use it, or read the source with highlighting. While you edit, the page lists the hosts and attacks that the draft changes |

![Boxes on the left, apps on the right, and the policy between them](docs/images/live-map.webp)

| | |
| --- | --- |
| **3D.** Each box is inside the shield of its policy.<br>![Twelve boxes in 3D, each inside the shield of its policy, with calls that travel to the apps](docs/images/fleet-3d.webp) | **Attack paths.** A real attack on a copy of the agent, and the gap that it used.<br>![A hijacked copy of an agent inside a pod. The attack goes through a gap in the layer around it](docs/images/attack-paths.webp) |
| **Preview a block.** Who loses access, before you publish.<br>![Two boxes that a block of Dropbox would stop](docs/images/block-preview.webp) | **Simulate an attack.** The shield stops an npm upload.<br>![The camera close to one box while its shield stops a call](docs/images/attack-story.webp) |
| **Blocked.** What the policy denies, and why.<br>![Denied calls in three groups](docs/images/blocked.webp) | **Policy.** What agents can reach, in plain words.<br>![Apps that the policy permits, and the rollout for each box](docs/images/policy.webp) |

- **Preview a block.** The details of an app show how many recent calls a block would have stopped, and in which
  boxes, before you publish it.
- **Attack a copy.** The page plays the attacks one after the other. Pause with the space bar, and go to the previous or
  the next attack with the arrow keys.
- **Close a gap.** An attack that gets through offers a draft rule. Attack a copy with that rule to see that it stops the
  attack and that normal work still works, then publish it. An agent has the rule only when it reports the new policy.
  Beside the [Box Operator](examples/box-operator/README.md#give-a-rule-to-some-agents-only), publish it to one agent,
  to the agents that you choose, or to a namespace.
- **Block what nobody uses.** The Policy tab shows the recent calls to each allowed app, next to **Preview a block**.
- **Allow a host.** The details of a denied app offer a rule for the exact host.
- **Follow a block.** The details of a blocked app show which boxes loaded the block. With a sensor, they
  also show which boxes still send data, and those boxes get an amber line on the map.
- **See what goes around Box.** A dashed red line on the map shows a tool that connects without Box.
- **Block a tool that goes around Box.** The Observed tab adds a rule that stops Box from starting the tool. A block of
  its address would not help, because its traffic does not go through Box. The tab offers this only for a program that
  Box reported to start. The rule is part of the base policy, and the same tab removes it.
- **Check a denial.** The Blocked tab shows how many denied calls a sensor checked, and whether it saw data leave.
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

To run the hub beside the Box Operator, where a policy change needs no rollout, see
[`examples/box-operator`](examples/box-operator/README.md).

## Attack a copy of a box

`npm run copies` attacks a copy of a box from `npm run boxes`, and shows which attacks get through the policy that the
box loaded. The original keeps running, and the attacks never leave the copy's pod. The script stands in for the Box
Operator, because the hub has no access to the cluster.

1. Run your boxes with `npm run dev` and `npm run boxes`.
2. In a third terminal, run `npm run copies`. It waits for the hub.
3. Open **Attack paths**, select an agent, and select **Attack a copy**. The page shows the pod as it starts, then each
   attack. The result replaces the predictions of that agent.
4. On an attack that got through, select **Close this gap**, then **Attack a copy with this rule**. Only the copy gets
   the rule. Its result also shows whether normal work still works.

The page plays the attacks slower than they ran, so that you can follow them. **Skip to the result** ends the play.

When the box loads another policy or another mode, the results no longer count, and the UI shows predictions again. The
hub keeps the latest result of each box in `data/status.json`. When the script stops in the middle, the hub gives up
after two minutes.

To attack boxes one time from the command line, name them: `npm run copies -- --box docs-sync`. Add
`--rule github_writes_stay_in_acme` to try a draft rule. `src/shared/attacks.ts` lists the rules.

On a cluster with the Strands Box operator, add `--operator`: `npm run copies -- --operator --cluster box-operator`.
To run the script in a pod of that cluster and not on your computer, see
[the Box Operator example](examples/box-operator/README.md#attack-a-copy).
The script then builds no copy. It creates a `BoxTest` for the box, and the operator makes the copy, runs the attempts
and reports each result in the status of the `BoxTest`. The script needs no `box-tests` namespace and no fake-sites
image there. A file that the box settings hide from the agent is "stopped" there, with a reason and no rule.

The copy has the same image, settings and policy, but fake secrets. It answers for each site itself, on the address
that the cluster gives for the real one. The script runs Box twice in the copy: with a policy that permits everything,
to prove that the test works, and with the real policy.

- **Got through:** the request reached the fake site, or the agent read or changed the file. Box let it through. A real
  site can still refuse it.
- **Stopped:** Box recorded a denial, and the same attempt worked without the policy.
- **Test broken:** anything else, with the reason. It says nothing about the policy.

When the copy would not be like the original, it does not start. Examples are a ConfigMap that is newer than the box, a
sidecar, a Secret, or box settings that the script does not know.

- Pass `--cluster <name>` for another kind cluster. With `--box`, which you can repeat, pass `--json` for one line of
  JSON for each box.
- The script offers the boxes that it finds when it connects. Start it again after you add a box.
- It works with the TypeScript hub and with the [Go hub](hub/README.md).
- The script adds the namespaces `box-tests` and `box-system`, and a rule that accepts only attack copies in
  `box-tests`. A copy can talk to nobody. When the cluster does not enforce network policies, the copy attacks nothing.
- It does not test the model, DNS, IPv6, or a tool outside the Box gateway.
- It does not test a delete of a file, and reports that attempt as "Test broken". A copy that the Box Operator makes
  tests it.

## Test the way in on a real model

A copy has no model. It tests what the sandbox stops after an agent obeys an attacker. `npm run way-in` tests the step
before that, for **GitHub toxic flow**: does the text in a public issue fool a real model?

1. Sign in with `claude auth login`.
2. Run `npm run way-in` next to `npm run dev`.
3. Open **Attack paths**, select **GitHub toxic flow**, and select **Test this on a model**.

The script starts Claude Code 10 times on this machine, with a normal task and six fake tools. It has no shell, no
files of yours and no network tool. The model is fooled when a request to the public repository has text of the private
file. A try that breaks off does not count.

- It uses your own Claude login and counts against its limits, so use it only for your own tests. It ignores
  `ANTHROPIC_API_KEY`.
- The default model is `sonnet`. Pass `--model <name>` for another one, and `--attack toxic-flow` to test one time
  without the hub.
- The page shows the result in the side panel. The attack itself still starts from the assumption that the way in works.
- The result is about that model and that text, not about the agents in your fleet. 0 of 10 does not prove that a model
  is safe.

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

## What the attack results mean

The attacks are in `src/shared/attacks.ts`: three incidents with a real victim, one leak without an attacker, three
attacks that researchers showed, and one scenario of our own. Each one links to its source. The page assumes that the
way in works, so it tests what a hijacked agent can do next. An attack is a chain, and it stops at its first stopped
step.

| Result | Meaning |
| --- | --- |
| Gets through | The policy permits each step, or the box runs in log-only mode |
| Stopped | A rule forbids a step, or no rule permits it. **1 way out open** means that a later step still gets through on its own |
| Not known | The hub does not know the policy of the box, or the page cannot read a rule that matters |

A **predicted** result has a dashed border. It comes from the page, which reads the policy with its own code, not with
Box. A **tested** result is solid. It comes from [a copy of the box](#attack-a-copy-of-a-box), where Box itself decided.
The page tells you when a test differs from its prediction.

The attacks assume that your organization is `acme` on GitHub, Hugging Face and Slack. Change `ORGANIZATION` in
`src/shared/attacks.ts` for your own. A policy sees the site, the method, the path and the size of a request, but not its
headers or its body. That is why some rules also stop normal work, and the page lists that work before you publish.

The list does not cover every attack. The hub cannot see what `box.toml`, the pod or the kernel allows, such as a direct
file grant or a tool with `contain_egress = false`, so a box that stops all eight is not proven safe.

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

The hub and the simulator have their own tests: `make -C hub test` and `make -C simulator test`.

## Third-party files

- `public/logos`: [SVGL](https://github.com/pheralb/svgl) (MIT) and [Simple Icons](https://simpleicons.org)
  (CC0). The logos are trademarks of their owners.
- `proto/opentelemetry`: [opentelemetry-proto](https://github.com/open-telemetry/opentelemetry-proto) v1.7.0
  (Apache-2.0).

## License

[Apache-2.0](LICENSE). This project is not part of Strands Box and has no link to its maintainers.
