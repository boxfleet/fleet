import {
  ATTACK_PATHS,
  predict,
  UNKNOWN_SITE,
  type AttackPath,
  type PathState,
  type Prediction,
} from "@/shared/attack-paths"
import { evidenceOf } from "@/shared/coverage"
import { parsePolicy } from "@/shared/dogwood"
import { isBlockableHost } from "@/shared/policy"
import { SERVICES, serviceOf } from "@/shared/services"
import type { BoxRun, Enforcement, Revision } from "@/shared/types"
import { LOCAL_ID, type FleetBox } from "./fleet-model"
import type { Flow } from "./flows"

export type BoxPaths =
  { revision: Revision; predictions: Prediction[] } | { reason: string }

const cache = new WeakMap<Revision, Map<Enforcement, BoxPaths>>()

function predictionsOf(revision: Revision, enforcement: Enforcement): BoxPaths {
  const known = cache.get(revision) ?? new Map<Enforcement, BoxPaths>()
  cache.set(revision, known)
  let paths = known.get(enforcement)
  if (!paths) {
    try {
      const predictions = predict(parsePolicy(revision.text), enforcement)
      paths = { revision, predictions }
    } catch {
      paths = { reason: "This page cannot read the policy of this box." }
    }
    known.set(enforcement, paths)
  }
  return paths
}

/** Uses the policy that the box reported, which can be older than the current one. */
export function pathsOf(run: BoxRun, revisions: Revision[]): BoxPaths {
  const { policy } = run
  if (!policy) return { reason: "This box has not reported its policy." }
  if (policy.subject.includes(","))
    return { reason: "This box loads more than one policy file." }
  const revision = revisions.findLast((known) => evidenceOf(run, known))
  return revision
    ? predictionsOf(revision, policy.enforcement)
    : { reason: "The hub does not have the policy that this box loaded." }
}

export const appOf = ({ acts: [act] }: AttackPath): string =>
  act.kind === "http" ? serviceOf(act.host).id : LOCAL_ID

export interface PathCell {
  box: FleetBox
  state: PathState
  prediction?: Prediction
  /** Why the hub cannot predict anything for this box. */
  reason?: string
  /** The box made permitted calls to the same app in the last minutes. */
  inUse: boolean
}

export interface PathRow {
  path: AttackPath
  cells: PathCell[]
  /** The app to block, when the current policy leaves the path open. */
  blockable?: string
}

const domainsOf = (app: string) =>
  SERVICES.find(({ id }) => id === app)?.domains ?? [app]

/** One row for each path, with a result for each box. A path that a policy does not name is stopped. */
export function matrixOf(
  boxes: FleetBox[],
  revisions: Revision[],
  flows: Flow[]
): PathRow[] {
  const columns = boxes.map((box) => ({
    box,
    paths: pathsOf(box.run, revisions),
    apps: new Set(
      flows
        .filter(
          (flow) => flow.permits > 0 && flow.box.run.boxName === box.run.boxName
        )
        .map(({ app }) => app)
    ),
  }))
  const current = revisions.at(-1)
  const next = current && predictionsOf(current, "enforce")
  const isOpenNext = (path: AttackPath) =>
    !!next &&
    "predictions" in next &&
    next.predictions.some((p) => p.path.id === path.id && p.state === "open")
  const paths = new Map(ATTACK_PATHS.map((path) => [path.id, path]))
  for (const { paths: found } of columns)
    if ("predictions" in found)
      for (const { path } of found.predictions) paths.set(path.id, path)
  return [...paths.values()].map((path) => {
    const app = appOf(path)
    const cells = columns.map(({ box, paths: found, apps }): PathCell => {
      const inUse = app !== LOCAL_ID && apps.has(app)
      if ("reason" in found)
        return { box, state: "unknown", reason: found.reason, inUse }
      const prediction = found.predictions.find((p) => p.path.id === path.id)
      return { box, state: prediction?.state ?? "stopped", prediction, inUse }
    })
    const canBlock =
      app !== LOCAL_ID &&
      path.id !== UNKNOWN_SITE &&
      isOpenNext(path) &&
      domainsOf(app).every(isBlockableHost)
    return { path, cells, blockable: canBlock ? app : undefined }
  })
}
