import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { renderPolicy } from "../src/shared/policy.ts"
import type { Revision } from "../src/shared/types.ts"

/** The digest Box reports: `sha256:` and lowercase hex over the policy text. */
export const digestOf = (text: string) =>
  `sha256:${createHash("sha256").update(text).digest("hex")}`

/**
 * Keeps every policy revision as an immutable `.dw` file that a Box can load. The name carries the
 * revision and hash, because Box v0.4.1 reports the file name and not the digest.
 */
export class RevisionStore {
  private readonly directory: string
  private readonly index: string
  readonly revisions: Revision[]

  constructor(directory: string, base: string) {
    this.directory = directory
    this.index = join(directory, "revisions.json")
    mkdirSync(directory, { recursive: true })
    this.revisions = this.read()
    if (this.revisions.length === 0) this.publish(base, [], [], "Baseline")
  }

  get current(): Revision {
    return this.revisions[this.revisions.length - 1]
  }

  publish(
    base: string,
    blockedHosts: string[],
    allowedHosts: string[],
    note: string
  ): Revision {
    const text = renderPolicy(base, blockedHosts, allowedHosts)
    const digest = digestOf(text)
    const rev = (this.revisions.at(-1)?.rev ?? 0) + 1
    const revision: Revision = {
      rev,
      fileName: `fleet-r${rev}-${digest.slice(7, 15)}.dw`,
      digest,
      base,
      blockedHosts,
      allowedHosts,
      text,
      note,
      createdAt: Date.now(),
    }
    writeFileSync(join(this.directory, revision.fileName), text)
    this.revisions.push(revision)
    writeFileSync(this.index, JSON.stringify(this.revisions, null, 2))
    return revision
  }

  private read(): Revision[] {
    try {
      const saved: Revision[] = JSON.parse(readFileSync(this.index, "utf8"))
      // Revisions from before the hub could allow a host have no list.
      return saved.map((revision) => ({
        ...revision,
        allowedHosts: revision.allowedHosts ?? [],
      }))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
      throw error
    }
  }
}
