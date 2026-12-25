import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import type { FleetStatus } from "./fleet.ts"

/** Keeps box status over a hub restart, because a box reports its policy only when it starts. */
export class StatusStore {
  private readonly file: string
  private saved = ""

  constructor(directory: string) {
    mkdirSync(directory, { recursive: true })
    this.file = join(directory, "status.json")
  }

  load(): FleetStatus {
    try {
      return JSON.parse(readFileSync(this.file, "utf8"))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.error(`hub: cannot read ${this.file}, so it starts empty`)
      }
      return { runs: [], profiles: [] }
    }
  }

  save(status: FleetStatus) {
    const text = JSON.stringify(status)
    if (text === this.saved) return
    const partial = `${this.file}.tmp`
    writeFileSync(partial, text)
    renameSync(partial, this.file)
    this.saved = text
  }
}
