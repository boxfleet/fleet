import { randomUUID } from "node:crypto"

import type { WayInRun } from "../src/shared/way-in.ts"

/** Longer than the slowest try, which is the longest time without a report. */
const LOST_AFTER_MS = 240_000

export type WayInReport = Pick<WayInRun, "state" | "model" | "tries" | "reason">

/** The latest test of the way in of each attack. */
export class WayIns {
  private readonly byAttack = new Map<string, WayInRun>()
  private readonly changed = new Set<string>()
  private heardAt = new Map<string, number>()
  private readonly clock: () => number

  constructor(clock: () => number) {
    this.clock = clock
  }

  get all(): WayInRun[] {
    return [...this.byAttack.values()]
  }

  /** Returns `undefined` when a test still runs. One at a time, because each one costs the user money. */
  start(attack: string): WayInRun | undefined {
    if (this.all.some(({ state }) => state === "running")) return undefined
    const run: WayInRun = {
      ...{ id: randomUUID(), attack, state: "running", tries: [] },
      requestedAt: this.clock(),
    }
    this.put(run)
    return run
  }

  /** Returns false when the hub does not wait for this test. */
  report(id: string, report: WayInReport): boolean {
    const run = this.all.find((known) => known.id === id)
    if (run?.state !== "running") return false
    const isRunning = report.state === "running"
    this.put({
      ...run,
      ...report,
      ...(!isRunning && { endedAt: this.clock() }),
    })
    return true
  }

  restore(runs: WayInRun[]) {
    for (const run of runs) this.byAttack.set(run.attack, run)
  }

  takeChanges(): WayInRun[] {
    for (const { id, state, attack, requestedAt } of this.all) {
      const heardAt = this.heardAt.get(attack) ?? requestedAt
      if (state !== "running" || this.clock() - heardAt < LOST_AFTER_MS)
        continue
      this.report(id, {
        state: "failed",
        reason: "The script that asks the model stopped answering",
        tries: [],
      })
    }
    const changes = [...this.changed].map((attack) =>
      this.byAttack.get(attack)!
    )
    this.changed.clear()
    return changes
  }

  private put(run: WayInRun) {
    this.byAttack.set(run.attack, run)
    this.heardAt.set(run.attack, this.clock())
    this.changed.add(run.attack)
  }
}
