# Draft and test a policy change

The **Test a policy** tab answers one question: what would a new policy break? It takes the calls that your agents
already made, and lets the new policy decide each of them again. No call is sent, and nothing reaches a box until you
publish the change yourself. Two command-line tools do the same work without the UI.

## In the UI

1. Build the simulator once, and start the Go hub with it:

   ```bash
   make -C simulator image
   make -C hub build
   HUB_SIMULATOR="$PWD/simulator/run.sh" hub/bin/hub
   ```

2. Open **Test a policy**. The replay starts with a policy that allows only the apps in use.
3. Switch off an app that the agents do not need. The calls play again, and each one that would stop breaks at the policy.
4. Read the result: which agents lose an app, which unused hosts the policy closes, and which calls are not certain.
5. Click **Use this policy**. It opens in the editor of the **Policy** tab, where you can change it.
6. Click **Publish to all boxes** when you agree with the result.

![Recorded calls fly from the agents through the new policy, which stops the calls to Dropbox](images/policy-replay.webp)

To test a change that you write yourself, click **Edit** in the **Policy** tab, and then **Test on real calls**. The test
includes the hosts that you blocked or allowed from the map. It covers all boxes of the hub, because they share one
policy. For one box, use `discover -box`.

Beside the Box Operator, a box can have guards and another policy. The tab then tests each box on the policy file
that the operator wrote for it, and only the boxes that have the tested policy. A list above the map selects another
policy than the fleet policy. See [`examples/box-operator`](../examples/box-operator/README.md#limits).

| Colour | A call that |
| --- | --- |
| Cream | worked, and still works |
| Red | worked, and the new policy stops it |
| Green in the timeline | was denied, and the new policy allows it |
| Amber | the replay is not certain about |
| Grey | the policy denied before, and still denies |

Box decides an HTTP call twice: for its connection and for its request. The replay shows both as one call. The
command-line tool counts each decision, so its numbers are higher. A long pause between calls plays shorter.

The [container image](../Dockerfile) of the hub includes the simulator, which needs a writable `/tmp`. In the image it
runs beside the hub, with the same network and permissions. For a hub without a simulator, forward its control port and
serve both functions from your computer:

```bash
cd hub
go run ./cmd/discover -hub http://127.0.0.1:4319 -serve 127.0.0.1:4320 -simulator ../simulator/run.sh
```

Then start the UI with `HUB_PORT=4319 ADVICE_PORT=4320 npm run web`.

## On the command line

| Tool | Question | Location |
| --- | --- | --- |
| `discover` | What did the agent use, and what is a narrower policy for it? | `hub/cmd/discover` |
| `box-policy-simulate` | Which recorded decisions does the new policy change? | `simulator` |

You need Go 1.27 for the first tool and Docker for the second one.

### 1. Draft a policy

```bash
cd hub
go run ./cmd/discover -hub http://127.0.0.1:4318 -box checkout -out ../change
```

This reads the recent decisions and the newest policy from a hub. To read a file of OTLP JSON lines, such as the one a
box writes, use `-records records.jsonl -baseline policy.dw` in place of `-hub`.

`discover` prints each destination in one of these groups:

| Group | Meaning | In the draft |
| --- | --- | --- |
| Review to allow | A rule permitted requests there | Yes, until you take it out with `-leave-out <host>` |
| Keep blocked | The policy denied every request | No |
| Investigate | The records do not say enough, for example a bare address or a connection without a request | No |
| Seen only on the network | Only a sensor saw the traffic, so Box made no decision | No |

An observed destination is not an approved one. A hijacked agent also leaves records, so review each destination.

The draft is the current policy, unchanged, with two more `forbid` rules. They deny each destination and each method
that is not in the list. In Dogwood a `forbid` always wins, so the draft can only permit less than the current policy.
It limits methods, but not paths. The tool refuses to draft from a policy that already has these two rules.

The folder then holds `baseline.dw`, `candidate.dw`, `report.json` with the evidence, and `cases.jsonl` with the
recorded decisions.

### 2. Compare the two policies

```bash
make -C simulator image
./simulator/compare.sh change
```

You can edit `candidate.dw` first, or name another `.dw` file in the folder as the second argument.

```text
Evaluated 368 of 382 recorded decisions with the engine of Box 0.4.1
  newly denied    16
  newly permitted 0
  unchanged       352 (319 permitted, 33 denied)
  unknown         14

NEWLY DENIED
      16  CONNECT registry.npmjs.org:443  observed_connections

UNKNOWN
      14  the baseline does not give the recorded verdict
              14  CONNECT slack.com:443
```

`impact.json` holds each case with its rules, and the digest of both policies. The tool uses the policy engine of the
Box release, runs no recorded request, and has no network. When Box would refuse a policy, the tool stops and shows the
error with its line.

**Unknown is not safe.** Read these cases yourself. A case is unknown when:

- the current policy does not give the recorded verdict, for example because the box still ran an earlier policy;
- the verdict depends on something that Box does not record: the resolved address, the size of the body, or whether
  Box intercepted the connection;
- a rule depends on earlier events.

An unknown input leaves a case unknown only when it could change the verdict.

## Limits

- The result covers the recorded decisions. It does not say what an agent does after a denial.
- Only connections and HTTP requests are compared. Files, processes, WebSockets and MCP tools are not.
- Box v0.4.1 does not record which policy made a decision. When an earlier policy gave the same verdict as the current
  one, the tool cannot see the difference.
- A permit does not mean that a request works. Box has other checks after the policy, and `box.toml` is not read.
- The hub keeps the last 20,000 decisions in memory, and a restart clears them. An earlier hub gives only its recent
  decisions. For a longer period, collect the records in a file.
- The engine is that of Box v0.4.1. For another release, change the tag in `simulator/Cargo.toml` and `BOX_VERSION`.

## Tests

`make -C simulator test` compares the simulator with a real Box. Three policies in `simulator/parity` ran in Box v0.4.1
with the same twelve requests, and one of them is a draft that `discover` wrote. The simulator must predict each verdict
from the records of the first policy, or say that it is unknown.

To record these runs again, name an image with Box v0.4.1 for Linux in `/opt/box`. The run uses a Docker network
without internet:

```bash
BOX_IMAGE=<image> make -C simulator parity
```
