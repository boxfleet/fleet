# Draft and test a policy change

Two command-line tools help you to change a policy with evidence. Neither one changes a policy or a box.

| Tool | Question | Location |
| --- | --- | --- |
| `discover` | What did the agent use, and what is a narrower policy for it? | `hub/cmd/discover` |
| `box-policy-simulate` | Which recorded decisions does the new policy change? | `simulator` |

You need Go 1.27 for the first tool and Docker for the second one.

## 1. Draft a policy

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

## 2. Compare the two policies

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
- The hub keeps recent decisions only. For a longer period, collect the records in a file.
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
