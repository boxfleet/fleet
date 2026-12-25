/**
 * Stands in for the Box Operator on one machine: it runs one real box with the fleet's current
 * policy and restarts the box when the policy changes.
 */
import { spawn, type ChildProcess } from "node:child_process"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { parseArgs } from "node:util"

import { hubEvents } from "../server/hub-events.ts"
import { ATTACK, STEP_MS } from "../src/shared/scenario.ts"
import type {
  AttackEvent,
  FleetSnapshot,
  Revision,
} from "../src/shared/types.ts"

const root = join(import.meta.dirname, "..")
const { values: options } = parseArgs({
  options: {
    name: { type: "string", default: "real-box" },
    group: { type: "string", default: "This machine" },
    agent: { type: "string", default: "custom" },
    hub: { type: "string", default: "http://127.0.0.1:4318" },
    box: { type: "string", default: join(root, ".box/core/box") },
    example: { type: "string", default: join(root, "examples/curl-agent") },
  },
})
if (!/^[\w.-]{1,32}$/.test(options.name)) {
  throw new Error("--name takes 1 to 32 letters, digits, `.`, `_` or `-`.")
}

const home = join(root, ".box/run", options.name)
const template = readFileSync(join(options.example, "box.toml"), "utf8")
const log = (message: string) => console.log(`runner: ${message}`)

// Box's own shell can reach the home of the user who starts the box, so the box gets a fake one.
const fakeHome = join(home, "home")
const project = join(fakeHome, "project")
const inbox = join(home, "inbox")
const environment = { ...process.env, HOME: fakeHome }
mkdirSync(project, { recursive: true })
mkdirSync(inbox, { recursive: true })
writeFileSync(join(project, ".env"), "DEMO_TOKEN=not-a-real-secret\n")
rmSync(join(inbox, "attack"), { force: true })

function render(directory: string, policy: string, script: string): string {
  const values: Record<string, string> = {
    name: options.name,
    group: options.group,
    agent: options.agent,
    hub: options.hub,
    policy,
    agent_script: script,
    box_dir: join(home, directory, "state"),
    workspace: project,
    home: fakeHome,
    inbox,
    step_seconds: String(STEP_MS / 1000),
  }
  mkdirSync(join(home, directory), { recursive: true })
  return template.replace(/\{\{(\w+)\}\}/g, (match, key) =>
    key in values ? JSON.stringify(values[key]) : match
  )
}

function save(directory: string, config: string): string {
  const file = join(home, directory, "box.toml")
  writeFileSync(file, config)
  return file
}

function exitOf(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    child.once("error", reject)
    child.once("exit", (code) => resolve(code ?? 1))
  })
}

/** Loads the policy in a box that does nothing. Returns why Box refuses it, if it does. */
async function refusalOf(policy: string): Promise<string | undefined> {
  mkdirSync(home, { recursive: true })
  const script = join(home, "nothing.sh")
  writeFileSync(script, "exit 0\n")
  // The check is not part of the fleet, so it sends no telemetry.
  const [config] = render("check", policy, script).split("[telemetry.fleet]")
  const child = spawn(options.box, ["run", "--config", save("check", config)], {
    stdio: ["ignore", "ignore", "pipe"],
    env: environment,
  })
  let output = ""
  child.stderr.on("data", (chunk) => (output += chunk))
  if ((await exitOf(child)) === 0) return undefined
  const error = output.split("\n").find((line) => line.includes(": error["))
  return (
    error?.split(/will not load: |error\[\w+\]: /).at(-1) ??
    "Box stopped without a reason."
  )
}

async function latest(): Promise<Revision | undefined> {
  const response = await fetch(`${options.hub}/api/fleet`)
  if (!response.ok) throw new Error(`the hub answered ${response.status}`)
  return ((await response.json()) as FleetSnapshot).revisions.at(-1)
}

async function reportRefusal(revision: Revision, reason: string) {
  const response = await fetch(`${options.hub}/api/refusals`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      box: options.name,
      fileName: revision.fileName,
      reason,
    }),
  })
  if (!response.ok) throw new Error(`the hub answered ${response.status}`)
}

let running: { child: ChildProcess; exit: Promise<number> } | undefined

async function stop() {
  const box = running
  running = undefined
  if (!box) return
  box.child.kill("SIGTERM")
  await box.exit
}

function start(policy: string) {
  const config = render("live", policy, join(options.example, "agent.sh"))
  const child = spawn(options.box, ["run", "--config", save("live", config)], {
    stdio: ["ignore", "inherit", "ignore"],
    env: environment,
  })
  const box = { child, exit: exitOf(child) }
  running = box
  void box.exit.then((code) => {
    if (running !== box) return
    log(`the box stopped with code ${code}`)
    running = undefined
  })
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void stop().then(() => process.exit(0)))
}

/** The agent in the box makes these attempts itself, with nothing secret in them. */
function attack() {
  const steps = ATTACK.steps.flatMap(({ act }) => {
    if (act.kind === "http") {
      const scheme = act.plain ? "http" : "https"
      return `http ${act.method} ${scheme}://${act.host}${act.path}`
    }
    return act.kind === "file" ? `read ${act.path}` : []
  })
  writeFileSync(
    join(inbox, "attack"),
    [`run-${Date.now()}`, ...steps, ""].join("\n")
  )
}

async function playAttacks() {
  for (;;) {
    try {
      for await (const { name, data } of hubEvents(options.hub, [
        options.name,
      ])) {
        if (name !== "attack") continue
        if ((data as AttackEvent).box !== options.name) continue
        log("the agent plays the demo attack")
        attack()
      }
    } catch {
      // The hub can restart, so try again.
    }
    await sleep(1000)
  }
}
void playAttacks()

let seen: number | undefined
let loaded: string | undefined
for (;;) {
  try {
    const revision = await latest()
    if (revision && revision.rev !== seen) {
      // A copy, because the box must not depend on a file that the hub can replace.
      mkdirSync(join(home, "policies"), { recursive: true })
      const policy = join(home, "policies", revision.fileName)
      writeFileSync(policy, revision.text)
      const reason = await refusalOf(policy)
      if (reason) {
        log(`Box refuses ${revision.fileName}: ${reason}`)
        await reportRefusal(revision, reason)
      } else {
        log(`${revision.fileName} loads, so the box restarts with it`)
        await stop()
        loaded = policy
      }
      seen = revision.rev
    }
    if (!running && loaded) start(loaded)
  } catch (error) {
    log((error as Error).message)
  }
  await sleep(1000)
}
