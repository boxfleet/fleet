import { createHash, randomBytes } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"

import {
  evaluate,
  parsePolicy,
  type Outcome,
} from "../../src/shared/dogwood.ts"
import {
  ATTACK,
  STEP_MS,
  type Act as PlainAct,
} from "../../src/shared/scenario.ts"
import type {
  AttackEvent,
  FleetSnapshot,
  Revision,
} from "../../src/shared/types.ts"
import {
  ControlPlane,
  decisionRecord,
  logsRequest,
  tracesRequest,
  type Batch,
  type ControlInput,
  type DecisionInput,
} from "../box-records.ts"
import { hubEvents } from "../hub-events.ts"
import { encodeProtobuf, type Signal } from "../otlp.ts"
import { ROSTER, type Act, type SimulatedBox } from "./roster.ts"

const HUB = process.env.HUB_URL ?? "http://127.0.0.1:4318"
const EXPORT_EVERY_MS = 250
const between = (low: number, high: number) =>
  low + Math.random() * (high - low)

function pick(acts: Act[]): Act {
  let roll = Math.random() * acts.reduce((sum, act) => sum + act.weight, 0)
  return acts.find((act) => (roll -= act.weight) < 0) ?? acts[0]
}

/** Box reports a generated ID in this form instead of the name in `box.toml`. */
const idOf = ({ name }: SimulatedBox) =>
  `box-${createHash("sha256").update(name).digest("hex").slice(0, 16)}`

class Box {
  private readonly spec: SimulatedBox
  private readonly id: string
  private runId = ""
  private plane = new ControlPlane()
  private rules: ReturnType<typeof parsePolicy> = []
  private batch: Batch = { policy: [], control: [] }
  private flipped = false
  private isRunning = false
  private attacks = 0
  private isAttacked = false

  constructor(spec: SimulatedBox) {
    this.spec = spec
    this.id = idOf(spec)
  }

  async live(current: () => Revision) {
    for (;;) {
      this.start(current())
      const end = Date.now() + (this.spec.lifetimeMs ?? Infinity)
      while (Date.now() < end || this.isAttacked) {
        await sleep(between(500, 2600))
        if (!this.spec.quiet && !this.isAttacked) this.act(pick(this.spec.acts))
      }
      this.isRunning = false
      this.control({ operation: "box_stopped", subject: this.id })
      await sleep(4000)
    }
  }

  /** Tells a restarted hub about this box, because the hub does not save simulated boxes. */
  reportAgain(revision: Revision) {
    this.install(revision)
  }

  async reload(revision: Revision) {
    if (this.spec.quiet) return
    await sleep(this.spec.reloadMs)
    this.install(revision)
  }

  /** A new attack takes the place of the one that still plays. */
  async attack() {
    if (!this.isRunning || this.spec.quiet) return
    const attack = ++this.attacks
    this.isAttacked = true
    for (const { act } of ATTACK.steps) {
      this.act(act)
      await sleep(STEP_MS)
      if (attack !== this.attacks) return
    }
    this.isAttacked = false
  }

  async export() {
    if (this.batch.policy.length + this.batch.control.length === 0) return
    const batch = this.batch
    this.batch = { policy: [], control: [] }
    const box = { boxName: this.id, runId: this.runId }
    await Promise.all([
      post("logs", logsRequest(box, batch)),
      post("traces", tracesRequest(box, batch)),
    ])
  }

  private start(revision: Revision) {
    this.runId = randomBytes(16).toString("hex")
    this.plane = new ControlPlane()
    this.flipped = false
    this.control({ operation: "box_started", subject: this.id })
    this.install(revision)
    this.control({ operation: "workload_started", subject: this.id })
    this.isRunning = true
  }

  private install(revision: Revision) {
    try {
      this.rules = parsePolicy(revision.text)
    } catch (error) {
      this.control({
        operation: "policy_refused",
        outcome: "refused",
        subject: revision.fileName,
        reason: (error as Error).message,
      })
      return
    }
    this.control({
      operation: "policy_installed",
      subject: revision.fileName,
      enforcement: this.spec.enforcement ?? "enforce",
      digest: this.spec.digest ? revision.digest : undefined,
    })
  }

  private control(input: ControlInput) {
    this.batch.control.push(this.plane.record(input))
  }

  private act(act: PlainAct) {
    if (act.kind === "http") {
      const address = {
        host: act.host,
        port: "443",
        ...(act.ip4 && { ip4: act.ip4 }),
      }
      const subject: DecisionInput["subject"] = [
        ["server.address", act.host],
        ["server.port", 443],
      ]
      const connected = this.decide(
        "net:connect",
        `${act.host}:443`,
        address,
        subject
      )
      if (!connected) return
      this.decide(
        "http:request",
        `${act.host}:443${act.path}`,
        { ...address, method: act.method, path: act.path },
        [...subject, ["http.request.method", act.method]]
      )
    } else if (act.kind === "file") {
      this.decide(act.action, act.path, { path: act.path }, [
        ["file.path", act.path],
      ])
    } else {
      this.decide("shell:exec", act.args.join(" "), { program: act.program }, [
        ["process.command", act.program],
        ["process.command_args", act.args],
        ["process.working_directory", "~/project"],
      ])
    }
  }

  /** Records one decision and returns whether the action goes ahead. */
  private decide(
    action: string,
    resource: string,
    input: Record<string, string>,
    subject: DecisionInput["subject"]
  ): boolean {
    const outcome: Outcome = evaluate(this.rules, action, input)
    const applied =
      outcome.verdict === "permit" || this.spec.enforcement !== "log_only"
    this.batch.policy.push(
      decisionRecord({
        action,
        resource,
        ...outcome,
        subject,
        ...(applied
          ? {}
          : {
              enforced: false,
              firstFlip: !this.flipped,
              wouldDeny: [outcome.rule],
            }),
      })
    )
    if (!applied) this.flipped = true
    return outcome.verdict === "permit" || !applied
  }
}

async function post(signal: Signal, request: object) {
  const response = await fetch(`${HUB}/v1/${signal}`, {
    method: "POST",
    headers: { "content-type": "application/x-protobuf" },
    body: encodeProtobuf(signal, request) as Uint8Array<ArrayBuffer>,
  })
  if (!response.ok) throw new Error(`hub answered ${response.status}`)
}

const register = () =>
  fetch(`${HUB}/api/profiles`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      profiles: ROSTER.map((spec) => ({
        boxName: idOf(spec),
        name: spec.name,
        agent: spec.agent,
        group: spec.group,
        simulated: true,
      })),
    }),
  })

let current: Revision | undefined
const boxes = ROSTER.map((spec) => new Box(spec))

function follow(revision: Revision) {
  const first = current === undefined
  current = revision
  if (first) {
    for (const box of boxes) void box.live(() => current!)
    setInterval(() => {
      for (const box of boxes) box.export().catch(() => undefined)
    }, EXPORT_EVERY_MS)
  } else {
    for (const box of boxes) void box.reload(revision)
  }
}

for (;;) {
  try {
    const events = hubEvents(
      HUB,
      ROSTER.map(({ name }) => name)
    )
    await register()
    console.log(`sim: ${boxes.length} simulated boxes report to ${HUB}`)
    let reported = false
    for await (const { name, data } of events) {
      if (name === "attack") {
        const { box } = data as AttackEvent
        void boxes[ROSTER.findIndex((spec) => spec.name === box)]?.attack()
        continue
      }
      if (name !== "snapshot" && name !== "delta") continue
      if (!reported && current) {
        for (const box of boxes) box.reportAgain(current)
      }
      reported = true
      const latest = (data as Partial<FleetSnapshot>).revisions?.at(-1)
      if (latest && latest.digest !== current?.digest) follow(latest)
      else if (latest) current = latest
    }
  } catch {
    // The hub restarts during development, so try again.
  }
  await sleep(1000)
}
