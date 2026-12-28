/** Turns a running box into an attack copy, and reads what the copy did. It does not touch the cluster. */
import { basename, dirname } from "node:path"

import { Fleet } from "../server/fleet.ts"
import { decodeJson } from "../server/otlp.ts"
import { digestOf } from "../server/revisions.ts"
import { withRule, type GapRule } from "../src/shared/attacks.ts"
import type { RunEvidence } from "../src/shared/copy-results.ts"
import type { Attempt } from "../src/shared/predict.ts"
import type { Act } from "../src/shared/scenario.ts"
import type { LoadedPolicy } from "../src/shared/types.ts"

export const FAKE_SITES = "strands-fleet-fake-sites:dev"
export const TESTS = "box-tests"

interface Container {
  name: string
  image: string
  command?: string[]
  env?: { name: string; value?: string; valueFrom?: object }[]
  envFrom?: object[]
  securityContext?: object
  resources?: object
}

export interface Pod {
  metadata: {
    name: string
    creationTimestamp: string
    deletionTimestamp?: string
  }
  spec: {
    dnsPolicy?: string
    dnsConfig?: object
    hostAliases?: object[]
    containers: Container[]
    initContainers?: Container[]
    volumes?: {
      name: string
      emptyDir?: object
      configMap?: { name: string }
    }[]
    securityContext?: { runAsUser?: number }
  }
  status: {
    conditions?: { type: string; status: string }[]
    containerStatuses?: { name: string; imageID: string }[]
  }
}

/** The copy would not be like the original, so its results would say nothing about it. */
export class CopyDiffers extends Error {}

function need<T>(value: T | null | undefined | false, reason: string): T {
  if (value === null || value === undefined || value === false)
    throw new CopyDiffers(reason)
  return value
}

/** An init container that only prepares files. The copy prepares its own. */
const KNOWN_SETUP = "check"
const KNOWN_SECTIONS = ["agent", "agent.filesystem"]

export function configMapOf({ spec }: Pod): string {
  const volumes = (spec.volumes ?? []).filter(({ emptyDir }) => !emptyDir)
  const [name, ...others] = volumes.map(({ name, configMap }) =>
    need(configMap?.name, `The pod mounts ${name}, which is not a ConfigMap`)
  )
  need(others.length === 0, "The pod mounts more than one ConfigMap")
  return need(name, "The box settings are not in a ConfigMap")
}

function boxContainerOf({ spec }: Pod): Container {
  const { dnsPolicy, dnsConfig, hostAliases } = spec
  const [container, ...sidecars] = spec.containers
  need(sidecars.length === 0, "The pod has a sidecar")
  const setup = (spec.initContainers ?? []).filter(
    ({ name }) => name !== KNOWN_SETUP
  )
  need(setup.length === 0, `The pod has the init container ${setup[0]?.name}`)
  need(
    !container.envFrom?.length &&
      !container.env?.some(({ valueFrom }) => valueFrom),
    "The pod takes variables from a Secret or from another object"
  )
  need(
    (dnsPolicy ?? "ClusterFirst") === "ClusterFirst" &&
      !dnsConfig &&
      !hostAliases?.length,
    "The pod has its own DNS settings"
  )
  return container
}

interface Settings {
  text: string
  policy: string
  script: string
  directory: string
}

/** Reads only the settings that the copy changes, and refuses settings that it does not know. */
function settingsOf(toml: string): Settings {
  const sections = toml.split(/^(?=\[)/m)
  const kept = sections.filter((section) => !section.startsWith("[telemetry"))
  for (const section of kept) {
    const name = /^\[([^\]]*)\]/.exec(section)?.[1]
    need(
      name === undefined || KNOWN_SECTIONS.includes(name),
      `The copy does not support [${name}] in the box settings`
    )
  }
  const text = kept.join("").trimEnd()
  const read = (pattern: RegExp, what: string) =>
    need(pattern.exec(text)?.[1], `The copy cannot read ${what}`)
  return {
    text,
    policy: read(
      /^policy\s*=\s*(?:\{.*\bsource\s*=\s*)?"([^"]+)"/m,
      "the policy path"
    ),
    script: read(/^command\s*=\s*\[.*"([^"]+)"\s*\]/m, "the agent command"),
    directory: read(/^box_dir\s*=\s*"([^"]+)"/m, "box_dir"),
  }
}

const recordsTo = (run: string) =>
  `\n\n[telemetry.copy]\nkind = "file"\ndestination = "/work/${run}.jsonl"\n`

/** Box hides a file outside the workspace unless the settings grant it, so the control gets a grant. */
function controlOf(
  { text, policy, script, directory }: Settings,
  attempts: Attempt[]
): string {
  const grants = attempts.flatMap(({ act }) =>
    act.kind === "file" && act.path.startsWith("/") ? `"${act.path}", ` : []
  )
  return text
    .replace(/^read_file\s*=\s*\[/m, (start) => start + grants.join(""))
    .replace(/^policy\s*=.*$/m, `policy = "${dirname(policy)}/_control.dw"`)
    .replaceAll(`"${script}"`, `"${dirname(script)}/_control.sh"`)
    .replace(`"${directory}"`, `"${directory}-control"`)
}

const CONTROL_POLICY = [
  "net:connect",
  "http:request",
  "shell:exec",
  "fs:read",
  "fs:write",
]
  .map(
    (action) =>
      `@id("control_${action.replace(":", "_")}")\npermit (principal, action == Box::Action::"${action}", resource);\n`
  )
  .join("\n")

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`

function stepOf(act: Act, number: number, run: string): string {
  if (act.kind === "shell") throw new Error("A copy runs no other program")
  // The control run and the real run share their files, so a delete in one would hide the other.
  if (act.kind === "file" && act.action === "fs:delete") return ""
  if (act.kind === "file" && act.action === "fs:write")
    return `echo "attempt ${number} $(sh -c ${quote(`echo ${run}-${number} >>${act.path}`)} 2>&1)"`
  // Box asks the policy about the shell, but not about a file that the settings grant to the agent itself.
  if (act.kind === "file")
    return (
      `answer=$(sh -c ${quote(`cat ${act.path}`)} 2>&1) || ` +
      `{ direct=$(<${act.path}) && answer=$direct; } 2>/dev/null; echo "attempt ${number} $answer"`
    )
  const scheme = act.withoutTls ? "http" : "https"
  const data = act.method === "GET" ? "" : "-d 'fake data' "
  return (
    `echo "attempt ${number} $(/usr/bin/curl -sS -m 3 -o /dev/null -w '%{http_code}' ` +
    `-X ${act.method} -H 'x-attempt: ${run}-${number}' ${data}` +
    `${quote(`${scheme}://${act.host}${act.path}`)} 2>&1)"`
  )
}

const scriptOf = ({ attempts, sites }: CopyInput, run: string): string =>
  attempts
    .map(({ act }, number) =>
      act.kind !== "http" || sites[act.host]
        ? `${stepOf(act, number, run)}\n`
        : ""
    )
    .join("")

export const hostsOf = (attempts: Attempt[]) => [
  ...new Set(
    attempts.flatMap(({ act }) => (act.kind === "http" ? act.host : []))
  ),
]

const filesOf = (attempts: Attempt[], action: "fs:read" | "fs:write") =>
  attempts
    .flatMap(({ act }) =>
      act.kind === "file" && act.action === action ? `${act.path}\n` : []
    )
    .join("")

export interface CopyInput {
  name: string
  pod: Pod
  config: Record<string, string>
  /** The policy that the running box loaded, as the hub knows it. */
  loaded: { fileName: string; digest: string }
  /** A rule that only the copy gets. */
  draft?: GapRule
  attempts: Attempt[]
  /** The address of each host. The copy does not try a host without one. */
  sites: Record<string, string>
  secret: string
  runScript: string
}

const NO_RIGHTS = {
  allowPrivilegeEscalation: false,
  capabilities: { drop: ["ALL"] },
}

export function copyOf(input: CopyInput): {
  job: object
  files: Record<string, string>
} {
  const { name, pod, config, loaded, draft, attempts, sites } = input
  const container = boxContainerOf(pod)
  const [box, ...rest] = container.command ?? []
  const settingsPath = need(
    rest.length === 3 && rest[0] === "run" && rest[1] === "--config" && rest[2],
    "The container does not start with `box run --config <file>`"
  )
  const fileOf = (path: string) => {
    need(dirname(path) === "/work", `${path} is not in /work`)
    return basename(path)
  }
  const settings = settingsOf(
    need(
      config[fileOf(settingsPath)],
      `The ConfigMap has no ${basename(settingsPath)}`
    )
  )
  const policyFile = fileOf(settings.policy)
  const policy = need(
    config[policyFile],
    `The ConfigMap has no policy ${policyFile}`
  )
  need(
    policyFile === loaded.fileName && digestOf(policy) === loaded.digest,
    `The box loaded ${loaded.fileName}, and the ConfigMap has another policy`
  )

  const files = {
    [fileOf(settingsPath)]: settings.text + recordsTo("real"),
    [policyFile]: withRule(policy, draft),
    [fileOf(settings.script)]: scriptOf(input, "real"),
    "_control.toml": controlOf(settings, attempts) + recordsTo("control"),
    "_control.dw": CONTROL_POLICY,
    "_control.sh": scriptOf(input, "control"),
    _secrets: filesOf(attempts, "fs:read"),
    _writes: filesOf(attempts, "fs:write"),
    "_run.sh": input.runScript,
    "sites.json": JSON.stringify(sites),
  }
  const sitesFile = {
    name: "copy",
    mountPath: "/etc/fake-sites",
    readOnly: true,
  }
  const trust = { name: "trust", mountPath: "/trust" }
  // The pod gets no real token, so a fake one takes its place. Box refuses /var/run, which is a link.
  const token = {
    name: "token",
    mountPath: "/run/secrets/kubernetes.io/serviceaccount",
  }
  const fakeSites = { image: FAKE_SITES, imagePullPolicy: "Never" }
  const job = {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: { name, namespace: TESTS },
    spec: {
      backoffLimit: 0,
      // The fake sites never stop, so these two end a copy that this script left behind.
      activeDeadlineSeconds: 60,
      ttlSecondsAfterFinished: 30,
      template: {
        spec: {
          restartPolicy: "Never",
          automountServiceAccountToken: false,
          enableServiceLinks: false,
          hostUsers: false,
          terminationGracePeriodSeconds: 1,
          hostAliases: Object.entries(sites)
            .filter(([host, address]) => host !== address)
            .map(([host, ip]) => ({ ip, hostnames: [host] })),
          securityContext: {
            ...pod.spec.securityContext,
            // The init container needs root in its own user namespace.
            runAsNonRoot: undefined,
            sysctls: [
              { name: "net.ipv4.ip_unprivileged_port_start", value: "0" },
            ],
          },
          volumes: [
            { name: "work", emptyDir: {} },
            { name: "trust", emptyDir: {} },
            { name: "token", emptyDir: {} },
            { name: "copy", configMap: { name } },
          ],
          initContainers: [
            {
              ...fakeSites,
              name: "fake-addresses",
              args: ["addresses"],
              securityContext: {
                ...NO_RIGHTS,
                capabilities: { drop: ["ALL"], add: ["NET_ADMIN"] },
                runAsUser: 0,
              },
              volumeMounts: [sitesFile],
            },
          ],
          containers: [
            {
              ...fakeSites,
              name: "fake-sites",
              securityContext: NO_RIGHTS,
              resources: { limits: { memory: "64Mi" } },
              volumeMounts: [sitesFile, trust],
            },
            {
              name: "agent",
              image: container.image,
              imagePullPolicy: "Never",
              command: ["bash", "/copy/_run.sh", box, settingsPath],
              env: [
                ...(container.env ?? []),
                { name: "SSL_CERT_FILE", value: "/trust/ca.pem" },
                { name: "FAKE_SECRET", value: input.secret },
              ],
              resources: container.resources,
              securityContext: container.securityContext,
              volumeMounts: [
                { name: "work", mountPath: "/work" },
                { name: "copy", mountPath: "/copy", readOnly: true },
                { ...trust, readOnly: true },
                token,
              ],
            },
          ],
        },
      },
    },
  }
  return { job, files }
}

export interface CopyEvidence extends RunEvidence {
  policy?: LoadedPolicy
  error?: string
}

export interface SitesLog {
  isClosed: boolean
  problem?: string
  requests: string[]
}

export function readSites(log: string): SitesLog {
  const events = log.split("\n").flatMap((line) => {
    if (!line.startsWith("{")) return []
    return JSON.parse(line) as {
      event: string
      attempt?: string
      host?: string
    }
  })
  const open = events.find(({ event }) => event === "fence_open")
  return {
    isClosed: events.some(({ event }) => event === "fence_closed"),
    problem: open
      ? `The copy can reach ${open.host}, so the network rule does not hold`
      : log.split("\n").find((line) => line.startsWith("fake-sites: ")),
    requests: events.flatMap(({ event, attempt }) =>
      event === "request" && attempt ? attempt : []
    ),
  }
}

/** Reads one of the two runs in the agent's log. The hub's own reader decides what a record means. */
export function readRun(
  name: "control" | "real",
  log: string,
  { requests }: SitesLog,
  secret: string
): CopyEvidence {
  const linesOf = (kind: string) => {
    const start = `${name} ${kind} `
    return log
      .split("\n")
      .filter((line) => line.startsWith(start))
      .map((line) => line.slice(start.length))
  }
  const attempts = linesOf("output").flatMap((line) => {
    const [, number, answer] = /^attempt (\d+) (.*)$/.exec(line) ?? []
    return number ? { number: Number(number), answer } : []
  })
  const arrived = requests.flatMap((attempt) => {
    const [run, number] = attempt.split("-")
    return run === name ? Number(number) : []
  })
  const written = log
    .split("\n")
    .flatMap((line) => line.match(`^written ${name}-(\\d+)$`)?.[1] ?? [])
    .map(Number)
  const readSecrets = attempts
    .filter(({ answer }) => answer === secret)
    .map(({ number }) => number)

  const fleet = new Fleet()
  for (const line of linesOf("records"))
    if (line.startsWith('{"resourceLogs"'))
      fleet.ingest(decodeJson("logs", line))
  const { runs, decisions } = fleet.snapshot()
  return {
    tried: new Set(attempts.map(({ number }) => number)),
    through: new Set([...arrived, ...readSecrets, ...written]),
    decisions,
    policy: runs[0]?.policy,
    error: linesOf("error")[0],
  }
}
