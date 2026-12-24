# Strands Fleet

A live view of a fleet of [Strands Box](https://github.com/strands-agents/box) sandboxes: what each agent
calls, what its policy denies, and which boxes have loaded the current policy. It needs no operator. Boxes
send their OpenTelemetry records straight to the hub.

## Run

```bash
npm install
npm run dev
```

Open http://localhost:5188. `npm run dev` starts three processes:

| Process | What it does |
| --- | --- |
| `hub` | Receives OTLP on `127.0.0.1:4318`, keeps the fleet state in memory, stores policy revisions in `data/` |
| `sim` | Twelve simulated boxes that send records in Box's format. The UI marks them as simulated |
| `web` | The Vite dev server |

Run `npm run hub` and `npm run web` without `sim` to see real boxes only.

## Connect a real box

Add a telemetry target to `box.toml`:

```toml
[telemetry.fleet]
kind        = "otlp"
destination = "http://127.0.0.1:4318"
```

Point the box's policy at the current `.dw` file in `data/`. A box started from `strands-box run` loads a new
policy the next time it starts.

Records carry no agent type or group. Send them to the hub with `POST /api/profiles`.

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

## Limits

- The hub does not validate Dogwood. A box refuses a policy that it cannot load.
- Box does not resend failed exports, so counts can be low.
- The hub has no authentication. It binds to loopback and rejects other Host and Origin values.
- The format is pinned from Box source code, not from captured output of a running box.

## Tests

```bash
npm test
```

`tests/fixtures/box-format-*.json` hold the record names and attributes taken from Box source. To pin another
version, run `npx tsx scripts/pin-box-format.ts <git ref>`.

## Third-party files

- `public/logos`: [SVGL](https://github.com/pheralb/svgl) (MIT) and [Simple Icons](https://simpleicons.org)
  (CC0). The logos are trademarks of their owners.
- `proto/opentelemetry`: [opentelemetry-proto](https://github.com/open-telemetry/opentelemetry-proto) v1.7.0
  (Apache-2.0).
