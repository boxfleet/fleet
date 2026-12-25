import {
  ATTACK_PATHS,
  pathsIn,
  predict,
  unionOf,
  UNKNOWN_SITE,
  type AttackPath,
  type PathState,
  type Prediction,
} from "@/shared/attack-paths"
import { evidenceOf } from "@/shared/coverage"
import { parsePolicy, type Rule } from "@/shared/dogwood"
import { isBlockableHost } from "@/shared/policy"
import { SERVICES, serviceOf } from "@/shared/services"
import type { BoxRun, Enforcement, Revision } from "@/shared/types"
import { LOCAL_ID, type FleetBox } from "./fleet-model"
import type { Flow } from "./flows"

type Loaded = { rules: Rule[]; enforcement: Enforcement } | { reason: string }

const cache = new WeakMap<Revision, Rule[] | "unreadable">()

function rulesOf(revision: Revision): Rule[] | undefined {
  let rules = cache.get(revision)
  if (!rules) {
    try {
      rules = parsePolicy(revision.text)
    } catch {
      rules = "unreadable"
    }
    cache.set(revision, rules)
  }
  return rules === "unreadable" ? undefined : rules
}

function loadedBy(run: BoxRun, revisions: Revision[]): Loaded {
  const { policy } = run
  if (!policy) return { reason: "This box has not reported its policy" }
  if (policy.subject.includes(","))
    return { reason: "This box loads more than one policy file" }
  const revision = revisions.findLast((known) => evidenceOf(run, known))
  if (!revision)
    return { reason: "The hub does not have the policy that this box loaded" }
  const rules = rulesOf(revision)
  return rules
    ? { rules, enforcement: policy.enforcement }
    : { reason: "This page cannot read the policy of this box" }
}

export function pathsOf(
  run: BoxRun,
  revisions: Revision[]
): { predictions: Prediction[] } | { reason: string } {
  const loaded = loadedBy(run, revisions)
  return "reason" in loaded
    ? loaded
    : { predictions: predict(loaded.rules, loaded.enforcement) }
}

export const appOf = ({ acts: [act] }: AttackPath): string =>
  act.kind === "http" ? serviceOf(act.host).id : LOCAL_ID

export interface PathCell {
  box: FleetBox
  state: PathState
  prediction?: Prediction
  reason?: string
  inUse: boolean
}

export interface PathRow {
  path: AttackPath
  cells: PathCell[]
  blockableApp?: string
}

const domainsOf = (app: string) =>
  SERVICES.find(({ id }) => id === app)?.domains ?? [app]

export function matrixOf(
  boxes: FleetBox[],
  revisions: Revision[],
  flows: Flow[]
): PathRow[] {
  const loaded = boxes.map((box) => loadedBy(box.run, revisions))
  const policies = new Set(
    loaded.flatMap((found) => ("rules" in found ? [found.rules] : []))
  )
  const paths = unionOf([ATTACK_PATHS, ...[...policies].map(pathsIn)])
  const results = new Map(
    [...policies].map((rules) => [
      rules,
      {
        enforce: predict(rules, "enforce", paths),
        log_only: predict(rules, "log_only", paths),
      },
    ])
  )
  const current = revisions.at(-1)
  const currentRules = current && rulesOf(current)
  const afterRollout = currentRules && predict(currentRules, "enforce", paths)
  const inUse = new Set(
    flows
      .filter(({ permits }) => permits > 0)
      .map(({ box, app }) => `${box.run.boxName} ${app}`)
  )
  return paths.map((path, index) => {
    const app = appOf(path)
    const cells = boxes.map((box, column): PathCell => {
      const found = loaded[column]
      const shared = {
        box,
        inUse: app !== LOCAL_ID && inUse.has(`${box.run.boxName} ${app}`),
      }
      if ("reason" in found)
        return { ...shared, state: "unknown", reason: found.reason }
      const prediction = results.get(found.rules)![found.enforcement][index]
      return { ...shared, state: prediction.state, prediction }
    })
    const canBlock =
      app !== LOCAL_ID &&
      path.id !== UNKNOWN_SITE &&
      afterRollout?.[index].state === "open" &&
      domainsOf(app).every(isBlockableHost)
    return { path, cells, blockableApp: canBlock ? app : undefined }
  })
}
