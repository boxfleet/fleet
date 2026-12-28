import { coverageOf, evidenceOf, type Coverage } from "@/shared/coverage"
import { serviceOf, type Service } from "@/shared/services"
import type { AgentKind, BoxRun, Decision, Revision } from "@/shared/types"
import type { FleetView } from "./fleet-store"

/** Files and commands stay on the machine, so they share one place on the map. */
export const LOCAL_ID = "local"

export interface FleetBox {
  run: BoxRun
  name: string
  agent: AgentKind
  group: string
  simulated: boolean
  coverage: Coverage
}

export interface Destination {
  service: Service
  hosts: string[]
  requests: number
  denies: number
  lastSeenAt: number
  blocked: boolean
}

export const desiredOf = (view: FleetView): Revision | undefined =>
  view.revisions.at(-1)

interface Policies {
  revisions: Revision[]
  boxPolicies?: Map<string, Revision & { parts?: string[] }>
}

/** The policy that a box must load. A guard gives a box more rules than the newest revision has. */
export const desiredFor = (
  { revisions, boxPolicies }: Policies,
  boxName: string
): (Revision & { parts?: string[] }) | undefined =>
  boxPolicies?.get(boxName) ?? revisions.at(-1)

/** The policy that a run proves it loaded: the policy of its box, or a revision. */
export function loadedBy(known: Policies, run: BoxRun): Revision | undefined {
  const own = known.boxPolicies?.get(run.boxName)
  return own && evidenceOf(run, own)
    ? own
    : known.revisions.findLast((revision) => evidenceOf(run, revision))
}

export const nameOf = (view: FleetView, boxName: string): string =>
  view.profiles.get(boxName)?.name ?? boxName

export function boxesOf(view: FleetView): FleetBox[] {
  const boxes = [...view.runs.values()].map((run) => {
    const profile = view.profiles.get(run.boxName)
    return {
      run,
      name: nameOf(view, run.boxName),
      agent: profile?.agent ?? "custom",
      group: profile?.group ?? "Unassigned",
      simulated: profile?.simulated ?? false,
      coverage: coverageOf(run, desiredFor(view, run.boxName), view.now),
    } satisfies FleetBox
  })
  return boxes.sort(
    (a, b) =>
      Number(a.simulated) - Number(b.simulated) ||
      a.group.localeCompare(b.group) ||
      a.name.localeCompare(b.name) ||
      a.run.startedAt - b.run.startedAt
  )
}

export function destinationsOf(view: FleetView): Destination[] {
  const blockedHosts = desiredOf(view)?.blockedHosts ?? []
  const byService = new Map<string, Destination>()
  for (const stat of view.hosts.values()) {
    const service = serviceOf(stat.host)
    const known = byService.get(service.id)
    const destination = known ?? {
      service,
      hosts: [],
      requests: 0,
      denies: 0,
      lastSeenAt: 0,
      blocked: service.domains.every((domain) => blockedHosts.includes(domain)),
    }
    destination.hosts.push(stat.host)
    destination.requests += stat.permits + stat.denies
    destination.denies += stat.denies
    destination.lastSeenAt = Math.max(destination.lastSeenAt, stat.lastSeenAt)
    byService.set(service.id, destination)
  }
  return [...byService.values()]
}

/** Where a decision goes on the map. A permitted connection has no place: its request follows. */
export function destinationIdOf(decision: Decision): string | undefined {
  if (!decision.host) return LOCAL_ID
  if (decision.verdict === "permit" && !decision.method) return undefined
  return serviceOf(decision.host).id
}

export const COVERAGE_LABEL: Record<Coverage, string> = {
  enforced: "Enforced",
  pending: "Pending",
  log_only: "Log only",
  refused: "Refused",
  silent: "Silent",
  ended: "Ended",
}

export const COVERAGE_MEANING: Record<Coverage, string> = {
  enforced: "This box loaded the current policy and applies it.",
  pending: "This box has not reported the current policy.",
  log_only:
    "This box loaded the current policy, but lets denied actions through.",
  refused: "This box could not load the current policy.",
  silent:
    "No record for 90 seconds. Box sends no heartbeat, so its state is unknown.",
  ended: "This run ended.",
}

export function ageOf(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000))
  if (seconds < 2) return "now"
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.round(seconds / 60)
  return minutes < 60 ? `${minutes}m ago` : `${Math.round(minutes / 60)}h ago`
}

const ACTIONS: Record<string, string> = {
  "fs:read": "Read a file",
  "fs:write": "Write a file",
  "fs:delete": "Delete a file",
  "fs:move": "Move a file",
  "net:connect": "Connect",
  "http:request": "Send a request",
  "websocket:connect": "Open a WebSocket",
  "shell:exec": "Run a command",
  "shell:spawn": "Start a program",
  "mcp:call": "Call a tool",
}

export const actionText = (action: string) => ACTIONS[action] ?? action

export function summaryOf(decision: Decision): string {
  if (decision.host) {
    return decision.method
      ? `${decision.method} ${decision.host}`
      : decision.host
  }
  return decision.file ?? decision.commandArgs?.join(" ") ?? decision.resource
}
