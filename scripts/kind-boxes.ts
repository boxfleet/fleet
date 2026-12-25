/**
 * Stands in for the Box Operator on a local kind cluster: it runs a few real boxes in pods and
 * rolls out each new policy of the hub. A pod whose box refuses the policy does not replace the old one.
 */
import { execFile } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { parseArgs, promisify } from "node:util"

import type { FleetSnapshot, Revision } from "../src/shared/types.ts"

const BOXES = [
  {
    name: "repo-watch",
    group: "Platform",
    urls: [
      "https://github.com/robots.txt",
      "https://registry.npmjs.org/left-pad",
      "https://example.com/",
    ],
  },
  {
    name: "docs-sync",
    group: "Docs",
    urls: [
      "https://content.dropboxapi.com/",
      "https://github.com/robots.txt",
      "https://slack.com/robots.txt",
    ],
  },
  {
    name: "model-scout",
    group: "Research",
    urls: [
      "https://huggingface.co/robots.txt",
      "https://pypi.org/simple/six/",
      "https://example.com/",
    ],
  },
  {
    name: "ticket-triage",
    group: "Support",
    urls: ["https://api.linear.app/", "https://slack.com/robots.txt"],
  },
]

const IMAGE = "strands-fleet-box:v0.4.1"
const root = join(import.meta.dirname, "..")
const example = join(root, "examples/kubernetes")
const { values: options } = parseArgs({
  options: {
    cluster: { type: "string", default: "strands-fleet" },
    namespace: { type: "string", default: "strands-fleet" },
    hub: { type: "string", default: "http://127.0.0.1:4318" },
    telemetry: { type: "string", default: "http://host.docker.internal:4318" },
  },
})
const archives = join(root, ".box/linux")
const kubeconfig = join(root, ".box", `${options.cluster}.kubeconfig`)
const log = (message: string) => console.log(`boxes: ${message}`)

const run = promisify(execFile)

/** The separate kubeconfig keeps this script away from every other cluster of the user. */
async function kubectl(args: string[], input?: object): Promise<string> {
  const call = run("kubectl", ["--kubeconfig", kubeconfig, ...args])
  if (input) call.child.stdin?.end(JSON.stringify(input))
  return (await call).stdout
}

/** The pods need user namespaces and an unmasked /proc, so the cluster needs Kubernetes 1.33 or later. */
async function startCluster() {
  const { stdout } = await run("kind", ["get", "clusters"])
  if (!stdout.split("\n").includes(options.cluster)) {
    log(`creates the kind cluster ${options.cluster}`)
    await run("kind", [
      ...["create", "cluster", "--name", options.cluster],
      ...["--kubeconfig", kubeconfig, "--wait", "120s"],
    ])
  } else {
    await run("kind", [
      ...["export", "kubeconfig", "--name", options.cluster],
      ...["--kubeconfig", kubeconfig],
    ])
  }
}

async function loadImage() {
  if (!existsSync(join(archives, "box.tar.gz"))) {
    throw new Error(
      "Put the Linux archive of Box v0.4.1 at .box/linux/box.tar.gz."
    )
  }
  log("builds the image")
  await run("docker", [
    ...["build", "-q", "--provenance=false", "-t", IMAGE],
    ...["-f", join(example, "Dockerfile"), archives],
  ])
  await run("kind", [
    ...["load", "docker-image", IMAGE, "--name", options.cluster],
  ])
}

const agent = readFileSync(join(example, "agent.sh"), "utf8")
const template = readFileSync(join(example, "box.toml"), "utf8")

function configOf(
  { name, group, urls }: (typeof BOXES)[number],
  fileName: string
): string {
  const values: Record<string, string> = {
    name,
    group,
    urls: urls.join(" "),
    policy: `/work/${fileName}`,
    hub: options.telemetry,
  }
  return template.replace(/\{\{(\w+)\}\}/g, (match, key) =>
    key in values ? JSON.stringify(values[key]) : match
  )
}

/** Loads the policy in a box that does nothing, so a refused policy stops the rollout. */
const PREPARE = `
set -e
mkdir -p /work/home/project
cp -L /fleet/* /work/
sed -e '/^\\[telemetry/,$d' -e 's#/work/agent.sh#/work/nothing.sh#' -e 's#/work/state#/work/check#' \\
  "/work/$NAME.toml" > /work/check.toml
exec /opt/box/box run --config /work/check.toml
`

function deploymentOf(name: string, config: string): object {
  const labels = { app: name }
  const work = { name: "work", mountPath: "/work" }
  const container = {
    image: IMAGE,
    imagePullPolicy: "Never",
    env: [
      { name: "NAME", value: name },
      { name: "HOME", value: "/work/home" },
    ],
    resources: { limits: { memory: "256Mi" } },
    securityContext: {
      allowPrivilegeEscalation: false,
      capabilities: { drop: ["ALL"] },
      // Box builds its own sandbox, which needs these two settings but no privilege.
      seccompProfile: { type: "Unconfined" },
      procMount: "Unmasked",
    },
  }
  return {
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name, namespace: options.namespace },
    spec: {
      strategy: { rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } },
      selector: { matchLabels: labels },
      template: {
        metadata: { labels },
        spec: {
          automountServiceAccountToken: false,
          hostUsers: false,
          terminationGracePeriodSeconds: 5,
          securityContext: {
            runAsNonRoot: true,
            runAsUser: 991,
            runAsGroup: 991,
            fsGroup: 991,
          },
          volumes: [
            { name: "work", emptyDir: {} },
            { name: "fleet", configMap: { name: config } },
          ],
          initContainers: [
            {
              ...container,
              name: "check",
              command: ["bash", "-c", PREPARE],
              volumeMounts: [work, { name: "fleet", mountPath: "/fleet" }],
            },
          ],
          containers: [
            {
              ...container,
              name: "box",
              command: [
                "/opt/box/box",
                "run",
                "--config",
                `/work/${name}.toml`,
              ],
              volumeMounts: [work],
            },
          ],
        },
      },
    },
  }
}

function manifestsOf({ fileName, text }: Revision): object {
  const config = fileName.replace(/\.dw$/, "")
  const configs = BOXES.map((box) => [
    `${box.name}.toml`,
    configOf(box, fileName),
  ])
  return {
    apiVersion: "v1",
    kind: "List",
    items: [
      {
        apiVersion: "v1",
        kind: "Namespace",
        metadata: { name: options.namespace },
      },
      {
        apiVersion: "v1",
        kind: "ConfigMap",
        metadata: { name: config, namespace: options.namespace },
        data: {
          [fileName]: text,
          "agent.sh": agent,
          "nothing.sh": "exit 0\n",
          ...Object.fromEntries(configs),
        },
      },
      ...BOXES.map(({ name }) => deploymentOf(name, config)),
    ],
  }
}

async function latest(): Promise<Revision | undefined> {
  const response = await fetch(`${options.hub}/api/fleet`)
  if (!response.ok) throw new Error(`the hub answered ${response.status}`)
  return ((await response.json()) as FleetSnapshot).revisions.at(-1)
}

async function reportRefusal(box: string, fileName: string) {
  const output = await kubectl([
    ...["-n", options.namespace, "logs", "-l", `app=${box}`, "-c", "check"],
    ...["--tail=50", "--ignore-errors"],
  ])
  const error = output.split("\n").find((line) => line.includes(": error["))
  if (!error) return log(`${box} did not start in time`)
  const reason = error.split(/will not load: |error\[\w+\]: /).at(-1)
  log(`${box} refuses ${fileName}: ${reason}`)
  const response = await fetch(`${options.hub}/api/refusals`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ box, fileName, reason }),
  })
  if (!response.ok) throw new Error(`the hub answered ${response.status}`)
}

async function rollOut(box: string, fileName: string) {
  try {
    await kubectl([
      ...["-n", options.namespace, "rollout", "status", `deploy/${box}`],
      "--timeout=60s",
    ])
    log(`${box} runs with ${fileName}`)
  } catch {
    await reportRefusal(box, fileName)
  }
}

await startCluster()
await loadImage()
let seen: number | undefined
for (;;) {
  try {
    const revision = await latest()
    if (revision && revision.rev !== seen) {
      log(`rolls out ${revision.fileName}`)
      await kubectl(["apply", "-f", "-"], manifestsOf(revision))
      await Promise.all(
        BOXES.map(({ name }) => rollOut(name, revision.fileName))
      )
      seen = revision.rev
    }
  } catch (error) {
    log((error as Error).message)
  }
  await sleep(1000)
}
