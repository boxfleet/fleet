import { serviceOf } from "@/shared/services"
import { totalAt } from "@/shared/trend"
import { LOCAL_ID, type FleetBox } from "./fleet-model"
import type { FleetView } from "./fleet-store"

/** The recent calls from one box to one app. */
export interface Flow {
  box: FleetBox
  app: string
  permits: number
  denies: number
  /** False once the policy stops every kind of call, although `permits` still counts older ones. */
  isOpen: boolean
}

export function flowsOf(view: FleetView, boxes: FleetBox[]): Flow[] {
  const byBox = new Map<string, FleetBox>()
  for (const box of boxes) {
    if (box.coverage !== "ended") byBox.set(box.run.boxName, box)
  }
  const flows = new Map<string, Flow>()
  for (const { boxName, host, permits, denies, open } of view.routes.values()) {
    const box = byBox.get(boxName)
    if (!box) continue
    const app = host ? serviceOf(host).id : LOCAL_ID
    const key = `${boxName} ${app}`
    const flow = flows.get(key) ?? {
      box,
      app,
      permits: 0,
      denies: 0,
      isOpen: false,
    }
    const recent = totalAt(permits, view.now)
    flow.permits += recent
    flow.isOpen ||= recent > 0 && !!open?.length
    flow.denies += totalAt(denies, view.now)
    flows.set(key, flow)
  }
  return [...flows.values()].filter(({ permits, denies }) => permits + denies)
}

export interface BlockEffect {
  /** Permitted calls that the block would have stopped. */
  calls: number
  stopped: Flow[]
  /** Boxes in log-only mode, where the calls would continue. */
  continues: Flow[]
}

export function effectOfBlock(flows: Flow[], app: string): BlockEffect {
  const affected = flows.filter((flow) => flow.app === app && flow.permits > 0)
  const isLogOnly = ({ box }: Flow) => box.coverage === "log_only"
  const stopped = affected.filter((flow) => !isLogOnly(flow))
  return {
    calls: stopped.reduce((sum, { permits }) => sum + permits, 0),
    stopped,
    continues: affected.filter(isLogOnly),
  }
}
