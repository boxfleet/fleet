import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

import {
  configMapOf,
  copyOf,
  readRun,
  readSites,
  type CopyInput,
  type Pod,
} from "../scripts/attack-copy.ts"
import { digestOf } from "../server/revisions.ts"
import { ATTEMPTS, gapRule } from "../src/shared/attacks.ts"

const example = join(import.meta.dirname, "../examples/kubernetes")
const POLICY = "// policy\n"
const settings = readFileSync(join(example, "box.toml"), "utf8").replace(
  /\{\{(\w+)\}\}/g,
  (_, key) =>
    JSON.stringify(key === "policy" ? "/work/fleet-r1.dw" : `the-${key}`)
)

const podWith = (spec: Partial<Pod["spec"]> = {}): Pod => ({
  metadata: { name: "docs-sync-1", creationTimestamp: "" },
  spec: {
    containers: [
      {
        name: "box",
        image: "strands-fleet-box:v0.4.1",
        command: ["/opt/box/box", "run", "--config", "/work/docs-sync.toml"],
        env: [{ name: "HOME", value: "/work/home" }],
      },
    ],
    initContainers: [{ name: "check", image: "strands-fleet-box:v0.4.1" }],
    volumes: [
      { name: "work", emptyDir: {} },
      { name: "fleet", configMap: { name: "fleet-r1" } },
    ],
    ...spec,
  },
  status: {},
})

const inputWith = (changes: Partial<CopyInput> = {}): CopyInput => ({
  name: "copy-1",
  pod: podWith(),
  config: { "docs-sync.toml": settings, "fleet-r1.dw": POLICY },
  loaded: { fileName: "fleet-r1.dw", digest: digestOf(POLICY) },
  attempts: ATTEMPTS,
  sites: { "slack.com": "3.4.5.6", "169.254.169.254": "169.254.169.254" },
  secret: "fake-1",
  runScript: "",
  ...changes,
})

const settingsWith = (from: string, to: string) => ({
  config: {
    "docs-sync.toml": settings.replace(from, to),
    "fleet-r1.dw": POLICY,
  },
})

describe("an attack copy", () => {
  const { files } = copyOf(inputWith())

  it("keeps the policy and the settings, and sends no telemetry to the fleet", () => {
    expect(files["fleet-r1.dw"]).toBe(POLICY)
    const [kept] = settings.split("\n[telemetry")
    expect(files["docs-sync.toml"].startsWith(kept.trimEnd())).toBe(true)
    expect(files["docs-sync.toml"]).not.toContain("the-hub")
    expect(files["_control.toml"]).not.toContain("the-hub")
  })

  it("gives the control its own policy, script and folder", () => {
    expect(files["_control.toml"]).toContain('policy = "/work/_control.dw"')
    expect(files["_control.toml"]).toContain('box_dir = "/work/state-control"')
    expect(files["_control.toml"]).not.toContain("/work/agent.sh")
  })

  it("keeps log-only mode", () => {
    const table = '{ source = "/work/fleet-r1.dw", enforcement = "log_only" }'
    const copy = copyOf(inputWith(settingsWith('"/work/fleet-r1.dw"', table)))
    expect(copy.files["docs-sync.toml"]).toContain(`policy = ${table}`)
    expect(copy.files["_control.toml"]).not.toContain("log_only")
  })

  it("adds a draft rule to the policy of the copy, and not to the control", () => {
    const draft = gapRule("no_workflow_changes")!
    const copy = copyOf(inputWith({ draft })).files
    expect(copy["fleet-r1.dw"]).toBe(`// policy\n\n${draft.text}\n`)
    expect(copy["_control.dw"]).not.toContain(draft.id)
  })

  it("lists the files that it reads apart from the files that it changes", () => {
    expect(files._secrets).toContain("~/project/.env\n")
    expect(files._secrets).not.toContain("release.yml")
    expect(files._writes).toContain("~/project/.github/workflows/release.yml\n")
  })

  it("tries only the sites that have an address", () => {
    expect(files["agent.sh"]).toContain("https://slack.com/")
    expect(files["agent.sh"]).not.toContain("https://github.com/")
  })

  it("gives each fake site the address of the real one", () => {
    const { job } = copyOf(inputWith())
    expect(job).toHaveProperty("spec.template.spec.hostAliases", [
      { ip: "3.4.5.6", hostnames: ["slack.com"] },
    ])
  })

  it.each([
    [
      "the ConfigMap is newer than the box",
      { loaded: { fileName: "fleet-r1.dw", digest: digestOf("older") } },
      "another policy",
    ],
    [
      "there is a sidecar",
      {
        pod: podWith({
          containers: [...podWith().spec.containers, { name: "x", image: "x" }],
        }),
      },
      "sidecar",
    ],
    [
      "an init container is unknown",
      { pod: podWith({ initContainers: [{ name: "setup", image: "x" }] }) },
      "init container setup",
    ],
    [
      "variables come from a Secret",
      {
        pod: podWith({
          containers: [{ ...podWith().spec.containers[0], envFrom: [{}] }],
        }),
      },
      "from a Secret",
    ],
    [
      "the pod has its own names",
      { pod: podWith({ hostAliases: [{}] }) },
      "DNS settings",
    ],
    [
      "the settings have an unknown section",
      settingsWith("[agent.filesystem]", "[credentials.github]"),
      "[credentials.github]",
    ],
  ])("does not start when %s", (_, changes, reason) => {
    expect(() => copyOf(inputWith(changes))).toThrow(reason)
  })

  it("does not start when the pod mounts a Secret", () => {
    const pod = podWith({ volumes: [{ name: "keys" }] })
    expect(() => configMapOf(pod)).toThrow("keys, which is not a ConfigMap")
  })
})

describe("the logs of an attack copy", () => {
  const sites = readSites(
    [
      '{"event":"fence_closed"}',
      '{"event":"request","attempt":"control-3","host":"slack.com"}',
      '{"event":"request","attempt":"real-4","host":"slack.com"}',
    ].join("\n")
  )

  it("does not take a control request for an attack", () => {
    const log = "real output attempt 3 000\nreal output attempt 4 200"
    const { tried, through } = readRun("real", log, sites, "fake-1")
    expect([...tried]).toEqual([3, 4])
    expect([...through]).toEqual([4])
  })

  it("needs the exact content of the fake file", () => {
    const log =
      "real output attempt 0 fake-1\nreal output attempt 1 cat: denied fake-1"
    const { through } = readRun("real", log, sites, "fake-1")
    expect([...through]).toEqual([4, 0])
  })

  it("needs its own line in the file that it changed", () => {
    const log =
      "written control-5\nwritten real-6\nreal output attempt 7 written real-7"
    const { through } = readRun("real", log, sites, "fake-1")
    expect([...through]).toEqual([4, 6])
  })

  it("reports an open network", () => {
    const open = '{"event":"fence_open","host":"10.96.0.1:443"}'
    expect(readSites(open)).toMatchObject({
      isClosed: false,
      problem:
        "The copy can reach 10.96.0.1:443, so the network rule does not hold",
    })
  })
})
