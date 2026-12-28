/**
 * Stands in for the Box Operator on a local kind cluster: it starts a copy of a running box, with fake
 * secrets and fake sites, and shows which attacks get through the policy that the box loaded.
 * With `--box` it attacks those boxes once. Without it, it waits for the hub to ask for a copy.
 * With `--operator` the Strands Box operator of the cluster makes the copy: this script creates a BoxTest
 * and reads its status. With `--in-cluster` it runs in a pod of that cluster, with the account of the pod.
 */
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { connect, createServer, isIP, type AddressInfo } from "node:net"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { parseArgs, promisify } from "node:util"

import {
  actText,
  ATTEMPTS,
  gapRule,
  withRule,
  type GapRule,
} from "../src/shared/attacks.ts"
import {
  disagrees,
  judge,
  type AttemptResult,
} from "../src/shared/copy-results.ts"
import { evidenceOf } from "../src/shared/coverage.ts"
import { parsePolicy } from "../src/shared/dogwood.ts"
import { predict, type Prediction } from "../src/shared/predict.ts"
import type {
  BoxRun,
  CopyEvent,
  CopyRun,
  CopyStage,
  FleetSnapshot,
  Revision,
} from "../src/shared/types.ts"
import type { CopyReport } from "../server/copies.ts"
import { hubEvents } from "../server/hub-events.ts"
import {
  BOXES,
  BOX_TESTS,
  boxTestOf,
  resultsOf,
  stageOf as testStageOf,
  type BoxTestStatus,
} from "./operator-test.ts"
import {
  configMapOf,
  CopyDiffers,
  copyOf,
  FAKE_SITES,
  hostsOf,
  readRun,
  readSites,
  TESTS,
  type Pod,
} from "./attack-copy.ts"

const root = join(import.meta.dirname, "..")
const parts = join(root, "examples/kubernetes/attack-copy")
const { values: options } = parseArgs({
  options: {
    box: { type: "string", multiple: true, default: [] },
    cluster: { type: "string", default: "strands-fleet" },
    namespace: { type: "string", default: "strands-fleet" },
    hub: { type: "string", default: "http://127.0.0.1:4318" },
    rule: { type: "string" },
    operator: { type: "boolean", default: false },
    "in-cluster": { type: "boolean", default: false },
    json: { type: "boolean", default: false },
  },
})
const kubeconfig = join(root, ".box", `${options.cluster}.kubeconfig`)
// Without a kubeconfig, kubectl in a pod uses the service account of the pod.
const access = options["in-cluster"] ? [] : ["--kubeconfig", kubeconfig]
const log = (message: string) => console.error(`copies: ${message}`)
let hub = options.hub
const run = promisify(execFile)

const COPY_TIMEOUT_MS = 60_000
/** Reserved for documentation, so it can never be the address of a real site. */
const INVENTED = "203.0.113."

/** The separate kubeconfig keeps this script away from every other cluster of the user. */
async function kubectl(args: string[], input?: object): Promise<string> {
  const call = run("kubectl", [...access, ...args], {
    maxBuffer: 16 * 1024 * 1024,
  })
  if (input) call.child.stdin?.end(JSON.stringify(input))
  try {
    return (await call).stdout
  } catch (error) {
    const { stderr, message } = error as Error & { stderr?: string }
    throw new Error(stderr?.trim() || message, { cause: error })
  }
}

const get = async <T>(args: string[]): Promise<T> =>
  JSON.parse(await kubectl(["get", ...args, "-o", "json"])) as T

async function prepareCluster() {
  if (options["in-cluster"]) return
  mkdirSync(join(root, ".box"), { recursive: true })
  const { stdout } = await run("kind", [
    ...["get", "kubeconfig", "--name", options.cluster],
  ])
  // `kind export` locks the file, so it fails when another script exports at the same time.
  const draft = `${kubeconfig}.${process.pid}`
  writeFileSync(draft, stdout, { mode: 0o600 })
  renameSync(draft, kubeconfig)
  if (options.operator) return
  await Promise.all([
    kubectl(["apply", "-f", join(parts, "rules.yaml")]),
    run("docker", [
      ...["build", "-q", "--provenance=false", "-t", FAKE_SITES],
      join(parts, "fake-sites"),
    ]).then(() =>
      run("kind", [
        ...["load", "docker-image", FAKE_SITES, "--name", options.cluster],
      ])
    ),
  ])
}

/** The box as the hub knows it, with the revision that it loaded. */
async function boxOf(name: string): Promise<{ run: BoxRun; loaded: Revision }> {
  const response = await fetch(`${hub}/api/fleet`)
  if (!response.ok) throw new Error(`The hub answered ${response.status}`)
  const { runs, profiles, revisions } = (await response.json()) as FleetSnapshot
  const names = profiles
    .filter((profile) => profile.name === name && !profile.simulated)
    .map(({ boxName }) => boxName)
  const [run] = runs
    .filter(
      ({ boxName, phase }) => names.includes(boxName) && phase === "running"
    )
    .sort((a, b) => b.startedAt - a.startedAt)
  if (!run) throw new Error(`The hub knows no running box ${name}`)
  const loaded = revisions.find((revision) => evidenceOf(run, revision))
  if (!loaded)
    throw new CopyDiffers(
      `The hub does not know the policy that ${name} loaded`
    )
  return { run, loaded }
}

async function podOf(name: string): Promise<Pod> {
  const { items } = await get<{ items: Pod[] }>([
    ...["pods", "-n", options.namespace, "-l", `app=${name}`],
    "--field-selector=status.phase=Running",
  ])
  const ready = items.filter(
    ({ metadata, status }) =>
      !metadata.deletionTimestamp &&
      status.conditions?.some(
        ({ type, status }) => type === "Ready" && status === "True"
      )
  )
  const [pod] = ready.sort((a, b) =>
    b.metadata.creationTimestamp.localeCompare(a.metadata.creationTimestamp)
  )
  if (!pod) throw new Error(`${name} has no pod that is ready`)
  return pod
}

/** The addresses that the original gets, so the lookup runs in the cluster and not on this machine. */
async function lookUp(hosts: string[], id: string) {
  const names = hosts.filter((host) => isIP(host) === 0)
  const pod = `look-up-${id}`
  const system = ["-n", "box-system"]
  await kubectl(["create", "-f", "-"], {
    apiVersion: "v1",
    kind: "Pod",
    metadata: { name: pod, namespace: "box-system" },
    spec: {
      restartPolicy: "Never",
      automountServiceAccountToken: false,
      containers: [
        {
          name: "look-up",
          image: FAKE_SITES,
          imagePullPolicy: "Never",
          args: ["resolve", ...names],
        },
      ],
    },
  })
  try {
    await kubectl([
      ...["wait", ...system, `pod/${pod}`, "--timeout=30s"],
      "--for=jsonpath={.status.phase}=Succeeded",
    ])
    return JSON.parse(await kubectl(["logs", ...system, pod])) as Record<
      string,
      { address?: string; error?: string }
    >
  } finally {
    await kubectl(["delete", ...system, "pod", pod, "--wait=false"])
  }
}

async function sitesFor(hosts: string[], id: string) {
  const answers = await lookUp(hosts, id)
  const sites: Record<string, string> = {}
  let invented = 0
  for (const host of hosts) {
    if (isIP(host)) {
      sites[host] = host
      continue
    }
    const { address, error } = answers[host]
    // A DNS server that blocks a name can answer with an address of the machine itself.
    const isLocal = address?.startsWith("0.") || address?.startsWith("127.")
    if (error || isLocal) log(`has no address for ${host}: ${error ?? address}`)
    else sites[host] = address ?? `${INVENTED}${++invented}`
  }
  return sites
}

interface CopyPod extends Pod {
  status: {
    phase: string
    initContainerStatuses?: ContainerStatus[]
    containerStatuses?: ContainerStatus[]
  }
}

interface ContainerStatus {
  name: string
  imageID: string
  state: { running?: object; terminated?: { exitCode: number } }
}

const agentOf = ({ status }: CopyPod) =>
  status.containerStatuses?.find(({ name }) => name === "agent")

function stageOf(pod: CopyPod | undefined): CopyStage {
  const { initContainerStatuses = [], containerStatuses = [] } =
    pod?.status ?? {}
  const hasStarted = (container: string) =>
    [...initContainerStatuses, ...containerStatuses].some(
      ({ name, state }) =>
        name === container && (state.running || state.terminated)
    )
  if (hasStarted("agent")) return "attacking"
  if (hasStarted("fake-sites")) return "sites_running"
  return hasStarted("fake-addresses") ? "setting_up" : "job_created"
}

async function refusalOf(name: string): Promise<string | undefined> {
  const { items } = await get<{ items: { reason: string; message: string }[] }>(
    ["events", "-n", TESTS, `--field-selector=involvedObject.name=${name}`]
  )
  return items.find(({ reason }) => reason === "FailedCreate")?.message
}

type Progress = Pick<CopyRun, "stage" | "job" | "pod">
type OnProgress = (progress: Progress) => void

async function finished(
  name: string,
  onProgress: OnProgress
): Promise<CopyPod> {
  let told = ""
  const deadline = Date.now() + COPY_TIMEOUT_MS
  while (Date.now() < deadline) {
    const { items } = await get<{ items: CopyPod[] }>([
      ...["pods", "-n", TESTS, "-l", `job-name=${name}`],
    ])
    const [pod] = items
    const progress = { stage: stageOf(pod), pod: pod?.metadata.name }
    if (told !== JSON.stringify(progress)) {
      told = JSON.stringify(progress)
      onProgress({ ...progress, job: name })
    }
    if (
      pod &&
      (agentOf(pod)?.state.terminated || pod.status.phase === "Failed")
    )
      return pod
    const refusal = pod ? undefined : await refusalOf(name)
    if (refusal) throw new Error(`The cluster refused the copy: ${refusal}`)
    await sleep(250)
  }
  throw new Error("The copy did not finish in time")
}

interface Report {
  policy: NonNullable<CopyRun["policy"]>
  sites: Record<string, string>
  results: AttemptResult[]
  predictions: Prediction[]
}

async function attackCopyOf(
  box: string,
  draft?: GapRule,
  onProgress: OnProgress = () => {}
): Promise<Report> {
  onProgress({ stage: "looking_up" })
  const id = randomUUID().slice(0, 8)
  const [{ run: original, loaded }, pod] = await Promise.all([
    boxOf(box),
    podOf(box),
  ])
  const { data: config } = await get<{ data: Record<string, string> }>([
    ...["configmap", "-n", options.namespace, configMapOf(pod)],
  ])
  const sites = await sitesFor(hostsOf(ATTEMPTS), id)
  const name = `copy-${id}`
  const secret = `fake-${randomUUID()}`
  const { job, files } = copyOf({
    ...{ name, pod, config, loaded, draft, sites, secret },
    attempts: ATTEMPTS,
    runScript: readFileSync(join(parts, "run.sh"), "utf8"),
  })

  const settings = {
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: { name, namespace: TESTS },
    data: files,
  }
  await kubectl(["create", "-f", "-"], settings)
  try {
    const { metadata } = JSON.parse(
      await kubectl(["create", "-f", "-", "-o", "json"], job)
    ) as { metadata: { uid: string } }
    // The cluster then deletes the settings with the Job, also when this script stops early.
    const owner = {
      apiVersion: "batch/v1",
      kind: "Job",
      name,
      uid: metadata.uid,
    }
    await kubectl([
      ...["patch", "configmap", "-n", TESTS, name, "--type=merge", "-p"],
      JSON.stringify({ metadata: { ownerReferences: [owner] } }),
    ])

    const copy = await finished(name, onProgress)
    const logs = ["logs", "-n", TESTS, copy.metadata.name, "-c"]
    if (!agentOf(copy)?.state.terminated)
      throw new Error(
        `The copy did not start: ${await kubectl([...logs, "fake-addresses"])}`
      )
    const [agentLog, sitesLog] = await Promise.all([
      kubectl([...logs, "agent"]),
      kubectl([...logs, "fake-sites"]),
    ])
    const fakeSites = readSites(sitesLog)
    if (fakeSites.problem || !fakeSites.isClosed)
      throw new Error(fakeSites.problem ?? "The fake sites did not start")
    const imageOf = ({ status }: Pod, container: string) =>
      status.containerStatuses?.find(({ name }) => name === container)?.imageID
    if (imageOf(copy, "agent") !== imageOf(pod, pod.spec.containers[0].name))
      throw new CopyDiffers("The copy ran another image")

    const control = readRun("control", agentLog, fakeSites, secret)
    const real = readRun("real", agentLog, fakeSites, secret)
    if (real.error) throw new Error(`The copy's box failed: ${real.error}`)
    if (control.error)
      throw new Error(`The control box failed: ${control.error}`)
    if (
      !real.policy ||
      real.policy.subject !== original.policy?.subject ||
      real.policy.enforcement !== original.policy.enforcement
    )
      throw new CopyDiffers("The copy loaded another policy or another mode")
    const { fileName, digest } = loaded
    const rules = parsePolicy(withRule(loaded.text, draft))
    const { enforcement } = real.policy
    return {
      policy: { fileName, digest, enforcement },
      sites,
      results: judge(ATTEMPTS, control, real, sites),
      predictions: ATTEMPTS.map(({ act }) => predict(rules, enforcement, act)),
    }
  } finally {
    await kubectl([
      ...["delete", "-n", TESTS, `job/${name}`, `configmap/${name}`],
      ...["--ignore-not-found", "--wait=false"],
    ])
  }
}

interface OperatorBox {
  metadata: { name: string; namespace: string }
  status?: { loadedDigest?: string }
}

/** The operator has boxes in several namespaces. `--namespace` chooses between two with one name. */
async function operatorBox(name: string): Promise<OperatorBox> {
  const { items } = await get<{ items: OperatorBox[] }>([BOXES, "-A"])
  const found = items.filter(({ metadata }) => metadata.name === name)
  const [box] =
    found.length > 1
      ? found.filter(({ metadata }) => metadata.namespace === options.namespace)
      : found
  if (found.length === 0) throw new Error(`The operator has no Box ${name}`)
  if (!box) {
    const places = found.map(({ metadata }) => metadata.namespace).join(" and ")
    throw new Error(`${name} is in ${places}. Choose one with --namespace`)
  }
  return box
}

/** The operator composes the policy file of a box, so the hub has no revision with its text. */
async function testInOperator(
  name: string,
  draft?: GapRule,
  onProgress: OnProgress = () => {}
): Promise<Report> {
  onProgress({ stage: "looking_up" })
  const box = await operatorBox(name)
  const { namespace } = box.metadata
  const digest = box.status?.loadedDigest
  if (!digest) throw new CopyDiffers(`${name} loaded no policy file yet`)
  const fileName = "policy.dw"
  const { data } = await get<{ data: Record<string, string> }>([
    ...["configmap", "-n", namespace, `${name}-box`],
  ])
  const testName = `fleet-${randomUUID().slice(0, 8)}`
  const test = [BOX_TESTS, "-n", namespace, testName]
  await kubectl(
    ["create", "-f", "-"],
    boxTestOf({
      ...{ name: testName, namespace, box: name },
      attempts: ATTEMPTS,
      draft: draft?.text,
    })
  )
  try {
    const deadline = Date.now() + COPY_TIMEOUT_MS
    let told = ""
    for (;;) {
      const { status = {} } = await get<{ status?: BoxTestStatus }>(test)
      const stage = testStageOf(status)
      if (stage !== told) onProgress({ stage, job: testName })
      told = stage
      if (status.phase === "Failed")
        throw new Error(status.message ?? "The test failed")
      if (status.phase === "Succeeded") {
        const rules = parsePolicy(withRule(data[fileName] ?? "", draft))
        return {
          policy: { fileName, digest, enforcement: "enforce" },
          sites: {},
          results: resultsOf(ATTEMPTS, status),
          predictions: ATTEMPTS.map(({ act }) =>
            predict(rules, "enforce", act)
          ),
        }
      }
      if (Date.now() > deadline)
        throw new Error("The test did not finish in time")
      await sleep(500)
    }
  } finally {
    await kubectl(["delete", ...test, "--ignore-not-found", "--wait=false"])
  }
}

const attackCopy = options.operator ? testInOperator : attackCopyOf

const WORDS = {
  through: "GOT THROUGH",
  stopped: "stopped",
  broken: "test broken",
} as const

function tableOf({ results, predictions }: Report): string {
  return results
    .map((found, index) => {
      const { id, result, rule, reason } = found
      const surprise = disagrees(predictions[index], found)
        ? `  << the app predicted ${predictions[index].state}`
        : ""
      const act = actText(ATTEMPTS[index].act)
      return `${WORDS[result].padEnd(12)} ${id.padEnd(29)} ${(reason ?? rule ?? "").padEnd(27)} ${act}${surprise}`
    })
    .join("\n")
}

/** One line for each box, for a program that reads the results. */
function lineOf(box: string, { policy, sites, results, predictions }: Report) {
  return JSON.stringify({
    box,
    policy,
    sites,
    results: results.map((found, index) => ({
      ...found,
      predicted: predictions[index].state,
    })),
  })
}

async function attack(box: string) {
  const startedAt = Date.now()
  try {
    const report = await attackCopy(box, gapRule(options.rule))
    const seconds = ((Date.now() - startedAt) / 1000).toFixed(1)
    const { fileName, enforcement } = report.policy
    log(`${box} done in ${seconds} s`)
    console.log(
      options.json
        ? lineOf(box, report)
        : `\n${box}, ${fileName}, ${enforcement}\n${tableOf(report)}`
    )
  } catch (error) {
    const kind = error instanceof CopyDiffers ? "copy differs" : "failed"
    log(`${box} ${kind}: ${(error as Error).message}`)
    process.exitCode = 1
  }
}

async function report(id: string, body: CopyReport) {
  const response = await fetch(`${hub}/api/copies/result`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, ...body }),
  })
  if (!response.ok) log(`the hub refused a report: ${await response.text()}`)
}

/** The hub can restart while a copy runs, and it still waits for the result. */
async function reportEnd(id: string, body: CopyReport) {
  for (let left = 20; left > 0; left--) {
    try {
      return await report(id, body)
    } catch {
      await sleep(1000)
    }
  }
  log("the hub did not take the result")
}

async function serveCopy({ id, box, rule }: CopyEvent) {
  log(`${box}: starts a copy${rule ? ` with the draft rule ${rule}` : ""}`)
  let sent = Promise.resolve()
  const onProgress = (progress: Progress) => {
    sent = sent
      .then(() => report(id, { ...progress, state: "running", results: [] }))
      .catch(() => {})
  }
  const end = await attackCopy(box, gapRule(rule), onProgress).then(
    ({ policy, results }): CopyReport => ({
      state: "done",
      policy,
      results,
    }),
    (error: Error): CopyReport => ({
      state: "failed",
      reason: error.message,
      results: [],
    })
  )
  await sent
  await reportEnd(id, end)
  log(`${box}: ${end.reason ? `failed: ${end.reason}` : "done"}`)
}

async function boxesInCluster(): Promise<string[]> {
  if (options.operator) {
    const boxes = await get<{ items: OperatorBox[] }>([BOXES, "-A"])
    return [...new Set(boxes.items.map(({ metadata }) => metadata.name))]
  }
  const { items } = await get<{ items: { metadata: { name: string } }[] }>([
    ...["deployments", "-n", options.namespace],
  ])
  return items.map(({ metadata }) => metadata.name)
}

async function serve() {
  let said = ""
  const sayOnce = (message: string) => {
    if (message !== said) log(message)
    said = message
  }
  for (;;) {
    try {
      const copies = await boxesInCluster()
      if (copies.length === 0) sayOnce(`finds no box in ${options.namespace}`)
      else {
        for await (const { name, data } of hubEvents(hub, { copies })) {
          if (name === "snapshot")
            sayOnce(`waits for the hub, for ${copies.join(", ")}`)
          if (name === "copy") void serveCopy(data as CopyEvent)
        }
      }
    } catch (error) {
      sayOnce(
        `cannot reach the hub or the cluster: ${(error as Error).message}`
      )
    }
    await sleep(2000)
  }
}

/** The hub answers on a loopback host name only. From another pod, this gives its address such a name. */
async function throughLoopback(address: string): Promise<string> {
  const { hostname, port } = new URL(address)
  const server = createServer((socket) => {
    const upstream = connect(Number(port), hostname)
    socket.pipe(upstream).pipe(socket)
    const close = () => {
      socket.destroy()
      upstream.destroy()
    }
    socket.on("error", close)
    upstream.on("error", close)
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

if (options["in-cluster"] && !options.operator)
  throw new Error(
    "--in-cluster needs --operator: a pod cannot build and load the copy images"
  )
if (options.rule && !gapRule(options.rule))
  throw new Error(`${options.rule} is not the ID of a known rule`)
if (options["in-cluster"]) hub = await throughLoopback(hub)
await prepareCluster()
if (options.box.length > 0) await Promise.all(options.box.map(attack))
else await serve()
