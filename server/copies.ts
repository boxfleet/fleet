import { randomUUID } from "node:crypto"

import { trim } from "../src/shared/trim.ts"
import { copyKey, type CopyRun } from "../src/shared/types.ts"

const MAX_COPIES = 500
/** The script gives up earlier, so a copy that is older has lost its script. */
const LOST_AFTER_MS = 120_000

export type CopyReport = Pick<
  CopyRun,
  "stage" | "job" | "pod" | "reason" | "policy" | "results"
> & { state: "running" | "done" | "failed" }

const hasEnded = ({ state }: CopyRun) => state === "done" || state === "failed"

/** The latest attack copy of each box, with and without a draft rule. */
export class Copies {
  private readonly byKey = new Map<string, CopyRun>()
  private changed = new Set<string>()
  private readonly clock: () => number

  constructor(clock: () => number) {
    this.clock = clock
  }

  get all(): CopyRun[] {
    return [...this.byKey.values()]
  }

  /** Returns `undefined` when a copy of this box still runs. */
  start(box: string, rule?: string): CopyRun | undefined {
    if (this.all.some((copy) => copy.box === box && !hasEnded(copy)))
      return undefined
    const copy: CopyRun = {
      id: randomUUID(),
      box,
      ...(rule && { rule }),
      state: "queued",
      requestedAt: this.clock(),
      results: [],
    }
    this.put(copy)
    return copy
  }

  /** Returns false when the hub does not wait for this copy. */
  report(id: string, report: CopyReport): boolean {
    const copy = this.all.find((known) => known.id === id)
    if (!copy || hasEnded(copy)) return false
    const { job = copy.job, pod = copy.pod } = report
    const next = { ...copy, ...report, job, pod }
    this.put(hasEnded(next) ? { ...next, endedAt: this.clock() } : next)
    return true
  }

  restore(copies: CopyRun[]) {
    for (const copy of copies) this.byKey.set(copyKey(copy), copy)
  }

  takeChanges(): CopyRun[] {
    for (const copy of this.all) {
      if (hasEnded(copy) || this.clock() - copy.requestedAt < LOST_AFTER_MS)
        continue
      this.report(copy.id, {
        state: "failed",
        reason: "The script that runs the copy stopped answering",
        results: [],
      })
    }
    const changes = [...this.changed].flatMap(
      (key) => this.byKey.get(key) ?? []
    )
    this.changed = new Set()
    return changes
  }

  private put(copy: CopyRun) {
    const key = copyKey(copy)
    this.byKey.delete(key)
    this.byKey.set(key, copy)
    trim(this.byKey, MAX_COPIES)
    this.changed.add(key)
  }
}
