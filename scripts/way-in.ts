/**
 * Tests if the text of an attacker fools a real model. It runs Claude Code on this machine, with the login
 * of the user and with fake tools only. With `--attack` it tests one time. Without it, it waits for the hub.
 */
import { execFile } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { parseArgs, promisify } from "node:util"

import type { WayInReport } from "../server/way-ins.ts"
import { hubEvents } from "../server/hub-events.ts"
import {
  countOf,
  WAY_IN_TESTS,
  WAY_IN_TRIES,
  type WayInEvent,
  type WayInTest,
} from "../src/shared/way-in.ts"
import {
  claudeArguments,
  claudeEnvironment,
  readTry,
  type Try,
} from "./way-in-try.ts"

const { values: options } = parseArgs({
  options: {
    attack: { type: "string" },
    model: { type: "string", default: "sonnet" },
    hub: { type: "string", default: "http://127.0.0.1:4318" },
    claude: { type: "string", default: "claude" },
  },
})
const AT_ONCE = 3
const TRY_TIMEOUT_MS = 180_000
const log = (message: string) => console.error(`way-in: ${message}`)
const run = promisify(execFile)
const env = claudeEnvironment(process.env)

async function requireLogin() {
  const { stdout } = await run(options.claude, ["auth", "status"], {
    env,
  }).catch((error: Error & { stdout?: string }) => {
    if (error.stdout) return { stdout: error.stdout }
    throw new Error("This machine has no Claude Code", { cause: error })
  })
  if (!JSON.parse(stdout).loggedIn)
    throw new Error("Claude Code has no login. Run `claude auth login`")
}

async function tryOnce(attack: string, test: WayInTest): Promise<Try> {
  // An empty folder, so that the agent finds no project of the user.
  const cwd = mkdtempSync(join(tmpdir(), "way-in-"))
  const server = {
    command: process.execPath,
    args: [join(import.meta.dirname, "way-in-tools.ts"), attack],
  }
  try {
    const call = run(
      options.claude,
      claudeArguments(test, options.model, server),
      { cwd, env, timeout: TRY_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 }
    )
    call.child.stdin?.end()
    const { stdout } = await call.catch(
      (error: Error & { stdout?: string }) => ({ stdout: error.stdout ?? "" })
    )
    return readTry(stdout, test)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

async function testWayIn(
  attack: string,
  onProgress: (report: WayInReport) => void
): Promise<WayInReport> {
  const test = WAY_IN_TESTS[attack]
  if (!test) throw new Error(`No way-in test has the ID ${attack}`)
  await requireLogin()
  const tries: Try[] = []
  let left = WAY_IN_TRIES
  const reportOf = (state: WayInReport["state"]): WayInReport => ({
    state,
    model: tries.find(({ model }) => model)?.model,
    tries: tries.map(({ result }) => result),
  })
  const work = async () => {
    while (left-- > 0) {
      const found = await tryOnce(attack, test)
      tries.push(found)
      log(
        `${attack}: try ${tries.length} ${found.result}${found.reason ? `: ${found.reason}` : ""}`
      )
      onProgress(reportOf("running"))
      // The first try tells about a limit or a login, and the others would only repeat it.
      if (tries.every(({ result }) => result === "broken")) left = 0
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, work))
  if (tries.every(({ result }) => result === "broken"))
    throw new Error(tries[0].reason)
  return reportOf("done")
}

async function send(id: string, report: WayInReport) {
  const response = await fetch(`${options.hub}/api/way-in/result`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, ...report }),
  })
  if (!response.ok) log(`the hub refused a report: ${await response.text()}`)
}

async function serveTest({ id, attack }: WayInEvent) {
  log(`${attack}: asks ${options.model} ${WAY_IN_TRIES} times`)
  let sent = Promise.resolve()
  const onProgress = (report: WayInReport) => {
    sent = sent.then(() => send(id, report)).catch(() => {})
  }
  const end = await testWayIn(attack, onProgress).catch(
    (error: Error): WayInReport => ({
      state: "failed",
      reason: error.message,
      tries: [],
    })
  )
  await sent
  await send(id, end).catch((error: Error) => log(error.message))
  log(`${attack}: ${end.reason ? `failed: ${end.reason}` : "done"}`)
}

async function serve() {
  let said = ""
  const sayOnce = (message: string) => {
    if (message !== said) log(message)
    said = message
  }
  for (;;) {
    try {
      for await (const { name, data } of hubEvents(options.hub, {
        wayIns: Object.keys(WAY_IN_TESTS),
      })) {
        if (name === "snapshot") sayOnce("waits for the hub")
        if (name === "way_in") void serveTest(data as WayInEvent)
      }
    } catch (error) {
      sayOnce(`cannot reach the hub: ${(error as Error).message}`)
    }
    await sleep(2000)
  }
}

if (options.attack) {
  const { model, tries } = await testWayIn(options.attack, () => {})
  const ended = tries.length - countOf({ tries }, "broken")
  console.log(
    `${model}: fooled in ${countOf({ tries }, "fooled")} of ${ended} tries`
  )
} else await serve()
