import { describe, expect, it } from "vitest"

import type { FleetBox } from "./fleet-model"
import { effectOfBlock, type Flow } from "./flows"

describe("the block preview", () => {
  const flow = (name: string, app: string, permits: number, coverage: string) =>
    ({ box: { name, coverage } as FleetBox, app, permits, denies: 1 }) as Flow

  it("counts only calls that a block would stop", () => {
    const flows = [
      flow("ci", "github", 4, "enforced"),
      flow("docs", "github", 3, "pending"),
      flow("notebook", "github", 9, "log_only"),
      flow("idle", "github", 0, "enforced"),
      flow("ci", "slack", 5, "enforced"),
    ]
    expect(effectOfBlock(flows, "github")).toEqual({
      calls: 7,
      stopped: [flows[0], flows[1]],
      continues: [flows[2]],
    })
  })
})
