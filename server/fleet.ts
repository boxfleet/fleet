import { isDeepStrictEqual } from "node:util"

import type {
  BoxProfile,
  BoxRun,
  Decision,
  Denial,
  FleetDelta,
  FleetSnapshot,
  HostStat,
  Revision,
  Route,
  RuleHits,
} from "../src/shared/types.ts"
import { SILENT_AFTER_MS } from "../src/shared/coverage.ts"
import { add, newTrend } from "../src/shared/trend.ts"
import { trim } from "../src/shared/trim.ts"
import { Copies } from "./copies.ts"
import { WayIns } from "./way-ins.ts"
import type { AttributeValue, Attributes, OtlpRecord } from "./otlp.ts"

const MAX_RUNS = 2_000
const MAX_HOSTS = 500
const MAX_ROUTES = 2_000
const MAX_OPEN_METHODS = 16
const MAX_DENIALS = 500
const MAX_RULES = 500
const MAX_DECISIONS = 400
const MAX_SEEN = 20_000
const ENDED_RUN_TTL_MS = 60_000
const SILENT_RUN_TTL_MS = 24 * 60 * 60_000

export type FleetStatus = Pick<
  FleetSnapshot,
  "runs" | "profiles" | "copies" | "wayIns"
>

const hasEnded = (run: BoxRun) =>
  run.phase === "stopped" || run.phase === "failed"

const text = (value: AttributeValue | undefined): string | undefined =>
  typeof value === "string" ? value : undefined
const count = (value: AttributeValue | undefined): number | undefined =>
  typeof value === "number" ? value : undefined
const texts = (value: AttributeValue | undefined): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : []

/** What was denied, without the parts that differ each time, such as a port or a path in a URL. */
function targetOf({ action, host, method, file, command, resource }: Decision) {
  if (host) return `${method ?? ""} ${host}`
  return `${action} ${file ?? command ?? resource}`
}

/** Moves the entry to the end, so that `trim` drops the entry that is quiet for longest. */
function renew<T>(
  entries: Map<string, T>,
  key: string,
  value: T,
  limit: number
) {
  entries.delete(key)
  entries.set(key, value)
  trim(entries, limit)
}

function openAfter(open: string[], decision: Decision): string[] {
  const { host, method = "", verdict, enforced } = decision
  const others = open.filter((one) => one !== method)
  if (verdict === "permit" || !enforced)
    return [...others, method].slice(-MAX_OPEN_METHODS)
  // One denied file or command says nothing about the others.
  if (!host) return open
  // Without its connection, no method gets through.
  return method ? others : []
}

export class Fleet {
  private readonly runs = new Map<string, BoxRun>()
  private readonly profiles = new Map<string, BoxProfile>()
  private readonly hosts = new Map<string, HostStat>()
  private readonly routes = new Map<string, Route>()
  private readonly denials = new Map<string, Denial>()
  private readonly ruleHits = new Map<string, RuleHits>()
  private readonly seen = new Set<string>()
  private decisions: Decision[] = []
  private revisions: Revision[] = []

  private changedRuns = new Set<string>()
  private removedRuns = new Set<string>()
  private changedHosts = new Set<string>()
  private changedRoutes = new Set<string>()
  private changedDenials = new Set<string>()
  private changedRules = new Set<string>()
  private changedProfiles = new Set<string>()
  private newDecisions: Decision[] = []
  private newRevisions: Revision[] = []

  readonly copies: Copies
  private copyable: string[] = []
  private isCopyableChanged = false

  readonly wayIns: WayIns
  private testableWayIns: string[] = []
  private isTestableChanged = false

  private readonly clock: () => number

  constructor(clock: () => number = Date.now) {
    this.clock = clock
    this.copies = new Copies(clock)
    this.wayIns = new WayIns(clock)
  }

  /** Returns how many records were new. Box sends each one as a log record and again as a span. */
  ingest(records: OtlpRecord[]): number {
    let accepted = 0
    for (const record of records) {
      const { resource } = record
      const runId = text(resource["strands.box.run.id"])
      const boxName = text(resource["strands.box.name"])
      // Only the box's own records are evidence. A relayed agent payload carries source "agent".
      if (resource["strands.box.source"] !== "box" || !runId || !boxName)
        continue
      if (
        record.scope !== "strands-box.policy" &&
        record.scope !== "strands-box.control"
      ) {
        continue
      }
      const id = `${record.traceId}:${record.spanId}`
      if (this.seen.has(id)) continue
      this.seen.add(id)

      const run = this.runOf(runId, boxName, record.at)
      if (record.scope === "strands-box.policy") this.decide(run, id, record)
      else this.control(run, record.attributes, record.at)
      this.changedRuns.add(runId)
      accepted++
    }
    trim(this.seen, MAX_SEEN)
    return accepted
  }

  register(profile: BoxProfile) {
    if (isDeepStrictEqual(this.profiles.get(profile.boxName), profile)) return
    this.profiles.set(profile.boxName, profile)
    this.changedProfiles.add(profile.boxName)
  }

  setTestableWayIns(attacks: string[]) {
    const next = [...new Set(attacks)].sort()
    if (isDeepStrictEqual(this.testableWayIns, next)) return
    this.testableWayIns = next
    this.isTestableChanged = true
  }

  setCopyable(boxes: string[]) {
    const next = [...new Set(boxes)].sort()
    if (isDeepStrictEqual(this.copyable, next)) return
    this.copyable = next
    this.isCopyableChanged = true
  }

  hasRealBox(name: string): boolean {
    return [...this.runs.values()].some((run) => {
      const profile = this.profiles.get(run.boxName)
      return (
        profile?.name === name && !profile.simulated && run.phase === "running"
      )
    })
  }

  /** Records a refusal that the operator saw, because Box exits before it can report one. */
  refuse(name: string, subject: string, reason: string): number {
    const live = [...this.runs.values()].filter(
      (run) =>
        this.profiles.get(run.boxName)?.name === name && run.phase === "running"
    )
    for (const run of live) {
      run.refusal = { subject, reason, at: this.clock() }
      this.changedRuns.add(run.runId)
    }
    return live.length
  }

  publish(revision: Revision) {
    this.revisions.push(revision)
    this.newRevisions.push(revision)
  }

  get desired(): Revision | undefined {
    return this.revisions.at(-1)
  }

  snapshot(): FleetSnapshot {
    return {
      now: this.clock(),
      runs: [...this.runs.values()],
      profiles: [...this.profiles.values()],
      hosts: [...this.hosts.values()],
      routes: [...this.routes.values()],
      denials: [...this.denials.values()],
      ruleHits: [...this.ruleHits.values()],
      decisions: this.decisions,
      revisions: this.revisions,
      copies: this.copies.all,
      copyable: this.copyable,
      wayIns: this.wayIns.all,
      testableWayIns: this.testableWayIns,
    }
  }

  /** What a restarted hub cannot learn again. The simulator reports its own boxes again. */
  status(): FleetStatus {
    const isReal = ({ boxName }: { boxName: string }) =>
      !this.profiles.get(boxName)?.simulated
    const runs = [...this.runs.values()].filter(
      (run) => isReal(run) && !hasEnded(run)
    )
    const names = new Set(runs.map((run) => run.boxName))
    return {
      runs,
      profiles: [...this.profiles.values()].filter((p) => names.has(p.boxName)),
      copies: this.copies.all,
      wayIns: this.wayIns.all,
    }
  }

  restore({ runs, profiles, copies = [], wayIns = [] }: FleetStatus) {
    for (const run of runs) this.runs.set(run.runId, run)
    for (const profile of profiles) this.profiles.set(profile.boxName, profile)
    this.copies.restore(copies)
    this.wayIns.restore(wayIns)
  }

  /** Everything that changed since the last call, or `undefined` when nothing did. */
  takeDelta(): FleetDelta | undefined {
    this.expireRuns()
    const delta: FleetDelta = {
      now: this.clock(),
      runs: [...this.changedRuns].flatMap((id) => this.runs.get(id) ?? []),
      removedRuns: [...this.removedRuns],
      profiles: [...this.changedProfiles].flatMap(
        (name) => this.profiles.get(name) ?? []
      ),
      hosts: [...this.changedHosts].flatMap((h) => this.hosts.get(h) ?? []),
      routes: [...this.changedRoutes].flatMap(
        (key) => this.routes.get(key) ?? []
      ),
      denials: [...this.changedDenials].flatMap(
        (key) => this.denials.get(key) ?? []
      ),
      ruleHits: [...this.changedRules].flatMap(
        (key) => this.ruleHits.get(key) ?? []
      ),
      decisions: this.newDecisions,
      revisions: this.newRevisions,
      copies: this.copies.takeChanges(),
      ...(this.isCopyableChanged && { copyable: this.copyable }),
      wayIns: this.wayIns.takeChanges(),
      ...(this.isTestableChanged && { testableWayIns: this.testableWayIns }),
    }
    this.changedRuns = new Set()
    this.removedRuns = new Set()
    this.changedHosts = new Set()
    this.changedRoutes = new Set()
    this.changedDenials = new Set()
    this.changedRules = new Set()
    this.changedProfiles = new Set()
    this.newDecisions = []
    this.newRevisions = []
    this.isCopyableChanged = false
    this.isTestableChanged = false
    return delta.copyable ||
      delta.testableWayIns ||
      Object.values(delta).some(
        (change) => Array.isArray(change) && change.length > 0
      )
      ? delta
      : undefined
  }

  private runOf(runId: string, boxName: string, at: number): BoxRun {
    let run = this.runs.get(runId)
    if (!run) {
      run = {
        runId,
        boxName,
        phase: "running",
        startedAt: at,
        lastSeenAt: this.clock(),
        permits: 0,
        denies: 0,
      }
      this.runs.set(runId, run)
      for (const id of this.runs.keys()) {
        if (this.runs.size <= MAX_RUNS) break
        this.runs.delete(id)
        this.removedRuns.add(id)
      }
    }
    run.lastSeenAt = this.clock()
    return run
  }

  private decide(run: BoxRun, id: string, record: OtlpRecord) {
    const a = record.attributes
    const decision: Decision = {
      id,
      runId: run.runId,
      boxName: run.boxName,
      at: record.at,
      action: text(a["strands.box.policy.action"]) ?? "",
      category: text(a["strands.box.policy.category"]) ?? "",
      resource: text(a["strands.box.policy.resource"]) ?? "",
      verdict: a["strands.box.policy.verdict"] === "permit" ? "permit" : "deny",
      cause: text(a["strands.box.policy.cause"]) ?? "",
      enforced: a["strands.box.policy.enforced"] !== false,
      rule: text(a["strands.box.policy.rule"]) ?? "",
      reason: text(a["strands.box.policy.reason"]),
      description: text(a["strands.box.policy.description"]),
      wouldDeny: texts(a["strands.box.policy.would_deny.ids"]),
      host: text(a["server.address"])?.toLowerCase(),
      port: count(a["server.port"]),
      method: text(a["http.request.method"]),
      file: text(a["file.path"]),
      command: text(a["process.command"]),
      commandArgs: texts(a["process.command_args"]),
    }
    if (decision.verdict === "permit") run.permits++
    else run.denies++

    this.decisions = [...this.decisions, decision].slice(-MAX_DECISIONS)
    this.newDecisions = [...this.newDecisions, decision].slice(-MAX_DECISIONS)
    // One HTTP call is two decisions, so a connection that goes ahead waits for its request.
    const goesAhead = decision.verdict === "permit" || !decision.enforced
    if (!decision.host || decision.method || !goesAhead) {
      if (decision.host) this.visit(decision.host, decision.verdict)
      this.travel(decision)
    }
    this.hit(decision.rule)
    if (decision.verdict === "deny") this.deny(decision)
  }

  private travel(decision: Decision) {
    const { boxName, host, verdict } = decision
    const now = this.clock()
    const key = `${boxName} ${host ?? ""}`
    const known = this.routes.get(key)
    const { permits, denies } = known ?? {
      permits: newTrend(now),
      denies: newTrend(now),
    }
    const open = openAfter(known?.open ?? [], decision)
    const route: Route = {
      boxName,
      host,
      permits: verdict === "permit" ? add(permits, now) : permits,
      denies: verdict === "deny" ? add(denies, now) : denies,
      ...(open.length > 0 && { open }),
    }
    renew(this.routes, key, route, MAX_ROUTES)
    this.changedRoutes.add(key)
  }

  private deny(decision: Decision) {
    const now = this.clock()
    const { boxName, rule, enforced, method } = decision
    const idOf = (what: Decision) =>
      JSON.stringify([boxName, rule, enforced, targetOf(what)])
    // Log-only mode denies the connection and then its request. The first row covers both.
    const connection = idOf({ ...decision, method: undefined })
    if (method && !enforced && this.denials.has(connection)) return
    const id = idOf(decision)
    const known = this.denials.get(id)
    const denial: Denial = {
      id,
      latest: decision,
      count: (known?.count ?? 0) + 1,
      firstAt: known?.firstAt ?? decision.at,
      trend: add(known?.trend ?? newTrend(now), now),
    }
    renew(this.denials, id, denial, MAX_DENIALS)
    this.changedDenials.add(id)
  }

  private hit(rule: string) {
    const hits = (this.ruleHits.get(rule)?.hits ?? 0) + 1
    renew(this.ruleHits, rule, { rule, hits }, MAX_RULES)
    this.changedRules.add(rule)
  }

  private visit(host: string, verdict: Decision["verdict"]) {
    const stat = this.hosts.get(host) ?? {
      host,
      permits: 0,
      denies: 0,
      lastSeenAt: 0,
    }
    if (verdict === "permit") stat.permits++
    else stat.denies++
    stat.lastSeenAt = this.clock()
    renew(this.hosts, host, stat, MAX_HOSTS)
    this.changedHosts.add(host)
  }

  private control(run: BoxRun, a: Attributes, at: number) {
    const outcome = text(a["strands.box.control.outcome"])
    const subject = text(a["strands.box.control.subject"]) ?? ""
    switch (text(a["strands.box.control.operation"])) {
      case "box_started":
        run.startedAt = at
        run.phase = "starting"
        break
      case "workload_started":
        run.phase = "running"
        break
      case "box_stopped":
        run.phase = outcome === "ok" ? "stopped" : "failed"
        break
      case "policy_installed":
        if (run.policy && run.policy.at > at) break
        run.policy = {
          subject,
          digest: text(a["strands.box.control.digest"]),
          enforcement:
            a["strands.box.control.enforcement"] === "log_only"
              ? "log_only"
              : "enforce",
          at,
        }
        run.refusal = undefined
        break
      case "policy_refused":
        run.refusal = {
          subject,
          reason: text(a["strands.box.control.reason"]) ?? "",
          at: this.clock(),
        }
        break
    }
  }

  private expireRuns() {
    const newest = new Map<string, number>()
    for (const { boxName, startedAt } of this.runs.values()) {
      newest.set(boxName, Math.max(startedAt, newest.get(boxName) ?? 0))
    }
    for (const run of this.runs.values()) {
      const quietFor = this.clock() - run.lastSeenAt
      // A hub that is down when a box stops never hears of it, so a later run is the evidence.
      const replaced = run.startedAt < newest.get(run.boxName)!
      if (
        (hasEnded(run) && quietFor > ENDED_RUN_TTL_MS) ||
        (replaced && quietFor > SILENT_AFTER_MS) ||
        quietFor > SILENT_RUN_TTL_MS
      ) {
        this.runs.delete(run.runId)
        this.removedRuns.add(run.runId)
      }
    }
  }
}
