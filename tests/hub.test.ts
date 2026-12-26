import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { request as httpRequest } from "node:http"
import { gzipSync } from "node:zlib"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import {
  ControlPlane,
  decisionRecord,
  logsRequest,
  tracesRequest,
} from "../server/box-records.ts"
import { Fleet } from "../server/fleet.ts"
import { hubEvents } from "../server/hub-events.ts"
import { createHub } from "../server/hub.ts"
import { encodeProtobuf } from "../server/otlp.ts"
import { digestOf, RevisionStore } from "../server/revisions.ts"
import { evaluate, parsePolicy } from "../src/shared/dogwood.ts"
import { renderPolicy } from "../src/shared/policy.ts"

const BASE = readFileSync(
  join(import.meta.dirname, "../policy/base.dw"),
  "utf8"
)
let directory: string,
  server: Server,
  url: string,
  fleet: Fleet,
  store: RevisionStore

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "strands-fleet-"))
  store = new RevisionStore(directory, BASE)
  fleet = new Fleet()
  server = createHub(fleet, store)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(async () => {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  rmSync(directory, { recursive: true })
})

const post = (
  path: string,
  body: unknown,
  headers: Record<string, string> = {}
) =>
  fetch(url + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  })
const otlp = (
  path: string,
  body: Uint8Array,
  headers: Record<string, string> = {}
) =>
  fetch(url + path, {
    method: "POST",
    headers: { "content-type": "application/x-protobuf", ...headers },
    body: body as Uint8Array<ArrayBuffer>,
  })

const [REAL_LOGS] = readFileSync(
  join(import.meta.dirname, "fixtures/real-box-v0.4.1.jsonl"),
  "utf8"
).split("\n")
const postRealBox = (headers: Record<string, string>) =>
  post("/v1/logs", JSON.parse(REAL_LOGS), headers)

describe("OTLP input", () => {
  it("shows a box as enforced after its protobuf logs and spans arrive", async () => {
    const box = { boxName: "web-checkout", runId: "aa" }
    const batch = {
      control: [
        new ControlPlane().record({
          operation: "policy_installed",
          subject: "policy.dw",
          enforcement: "enforce",
          digest: store.current.digest,
        }),
      ],
      policy: [
        decisionRecord({
          action: "net:connect",
          resource: "evil.example:443",
          verdict: "deny",
          cause: "no_match",
          rule: "<default-deny>",
          subject: [
            ["server.address", "evil.example"],
            ["server.port", 443],
          ],
        }),
      ],
    }
    const logs = encodeProtobuf("logs", logsRequest(box, batch))
    const answers = await Promise.all([
      otlp("/v1/logs", gzipSync(logs), { "content-encoding": "gzip" }),
      otlp("/v1/traces", encodeProtobuf("traces", tracesRequest(box, batch))),
    ])
    expect(answers.map((a) => a.status)).toEqual([200, 200])
    const { runs, hosts } = fleet.snapshot()
    expect(runs).toMatchObject([
      {
        boxName: "web-checkout",
        denies: 1,
        policy: { digest: store.current.digest },
      },
    ])
    expect(hosts).toMatchObject([{ host: "evil.example", denies: 1 }])
  })

  it("names a box from the headers that its operator set", async () => {
    await postRealBox({
      "x-fleet-box": "checkout",
      "x-fleet-group": "Payments",
      "x-fleet-agent": "codex",
    })
    expect(fleet.snapshot().profiles).toEqual([
      {
        boxName: "box-91c423705e97f68e",
        name: "checkout",
        group: "Payments",
        agent: "codex",
        simulated: false,
      },
    ])
  })

  it("answers 400 to a body that is not OTLP", async () => {
    expect(
      (await otlp("/v1/logs", new Uint8Array([255, 255, 255]))).status
    ).toBe(400)
  })
})

describe("refusals", () => {
  const reason = "unexpected end of input"

  it("ignores a refusal of an earlier policy", async () => {
    await postRealBox({ "x-fleet-box": "checkout" })
    const response = await post("/api/refusals", {
      box: "checkout",
      fileName: "fleet-r0-00000000.dw",
      reason,
    })
    expect(await response.json()).toEqual({ recorded: 0 })
  })

  it("marks the running box that the operator names", async () => {
    const box = { boxName: "box-0123456789abcdef", runId: "aa" }
    const control = new ControlPlane()
    const batch = {
      policy: [],
      control: [
        control.record({ operation: "box_started", subject: box.boxName }),
        control.record({ operation: "workload_started", subject: box.boxName }),
      ],
    }
    await otlp("/v1/logs", encodeProtobuf("logs", logsRequest(box, batch)), {
      "x-fleet-box": "checkout",
    })
    const { fileName } = store.current
    const response = await post("/api/refusals", {
      box: "checkout",
      fileName,
      reason,
    })
    expect(await response.json()).toEqual({ recorded: 1 })
    expect(fleet.snapshot().runs[0].refusal).toEqual({
      subject: fileName,
      reason,
      at: expect.any(Number),
    })
  })
})

describe("policy", () => {
  it("writes a blocked host into a new policy file with a matching digest", async () => {
    const response = await post("/api/block", { hosts: ["dropboxapi.com"] })
    expect(response.status).toBe(201)
    const file = readFileSync(join(directory, store.current.fileName), "utf8")
    expect(digestOf(file)).toBe(store.current.digest)
    expect(
      evaluate(parsePolicy(file), "net:connect", {
        host: "content.dropboxapi.com",
      })
    ).toMatchObject({ verdict: "deny", rule: "fleet_block_dropboxapi_com" })
    await post("/api/unblock", { hosts: ["dropboxapi.com"] })
    expect(store.current).toMatchObject({ rev: 3, blockedHosts: [] })
    expect(store.current.text).toBe(renderPolicy(BASE, []))
  })

  it("allows the exact host only, and stops when asked", async () => {
    await post("/api/allow", { hosts: ["api.stripe.com"] })
    const rules = parsePolicy(store.current.text)
    const verdict = (action: string, host: string) =>
      evaluate(rules, action, { host, method: "GET" }).verdict
    expect([
      verdict("net:connect", "api.stripe.com"),
      verdict("http:request", "api.stripe.com"),
      verdict("net:connect", "files.stripe.com"),
    ]).toEqual(["permit", "permit", "deny"])
    await post("/api/disallow", { hosts: ["api.stripe.com"] })
    expect(store.current.text).toBe(renderPolicy(BASE, []))
  })

  it("keeps its revisions after a restart", async () => {
    await post("/api/block", { hosts: ["slack.com"] })
    expect(new RevisionStore(directory, BASE).current).toEqual(store.current)
  })

  it.each(['x.com" || true || "', "localhost", "a..b", "x.com\n", ""])(
    "refuses %j as a host",
    async (host) => {
      expect((await post("/api/block", { hosts: [host] })).status).toBe(400)
      expect(store.current.rev).toBe(1)
    }
  )
})

describe("the attack demo", () => {
  const attack = (box: string) => post("/api/attack", { box })

  it("refuses a box that nobody plays", async () => {
    const plays = hubEvents(url, { plays: ["docs-writer"] })
    await plays.next()
    expect((await attack("web-checkout")).status).toBe(409)
    await plays.return(undefined)
  })

  it("tells only the caller that plays the box", async () => {
    const [plays, other] = [
      hubEvents(url, { plays: ["docs-writer", "ci-fixer"] }),
      hubEvents(url, { plays: ["real-box"] }),
    ]
    await Promise.all([plays.next(), other.next()])
    expect((await attack("ci-fixer")).status).toBe(202)
    await attack("real-box")
    expect(await nextAttack(plays)).toEqual({ box: "ci-fixer" })
    expect(await nextAttack(other)).toEqual({ box: "real-box" })
    await Promise.all([plays.return(undefined), other.return(undefined)])
  })
})

async function nextAttack(events: ReturnType<typeof hubEvents>) {
  for (;;) {
    const { value, done } = await events.next()
    if (done || value.name === "attack") return value?.data
  }
}

describe("callers", () => {
  it("refuses a web page from another origin", async () => {
    expect(
      (
        await post(
          "/api/block",
          { hosts: ["slack.com"] },
          { origin: "https://evil.example" }
        )
      ).status
    ).toBe(403)
    expect(
      (
        await post(
          "/api/block",
          { hosts: ["slack.com"] },
          { "content-type": "text/plain" }
        )
      ).status
    ).toBe(415)
  })

  it("refuses a rebound host name", async () => {
    const status = await new Promise((resolve) => {
      httpRequest(
        `${url}/api/fleet`,
        { headers: { host: "evil.example" } },
        (r) => resolve(r.statusCode)
      ).end()
    })
    expect(status).toBe(403)
  })
})
