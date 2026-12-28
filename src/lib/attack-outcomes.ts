import {
  ATTACKS,
  withRule,
  type Attack,
  type AttackStep,
  type GapRule,
  type NormalWork,
} from "@/shared/attacks"
import { disagrees, type AttemptResult } from "@/shared/copy-results"
import { evidenceOf } from "@/shared/coverage"
import { DEFAULT_DENY, parsePolicy, type Rule } from "@/shared/dogwood"
import { predict, type Attempt, type Prediction } from "@/shared/predict"
import {
  copyKey,
  type BoxRun,
  type CopyRun,
  type Enforcement,
  type Revision,
} from "@/shared/types"
import { loadedBy, type FleetBox } from "./fleet-model"

export type OutcomeState = Prediction["state"]

/** What happens to one attempt. A test replaces the prediction, except when the test itself did not work. */
export interface Outcome<T extends Attempt = Attempt> {
  attempt: T
  state: OutcomeState
  prediction: Prediction
  result?: AttemptResult
  isTested: boolean
}

export interface AttackOutcome {
  attack: Attack
  steps: Outcome<AttackStep>[]
  /** An attack stops at its first stopped step. */
  state: OutcomeState
  stoppedAt?: number
  /** Later steps that get through, although an earlier step stops the attack. */
  openExits: number
  isTested: boolean
}

export const isGap = ({ attempt, state }: Outcome<AttackStep>) =>
  state === "through" && !attempt.isNormalWork

export const isSurprise = ({ prediction, result }: Outcome) =>
  result !== undefined && disagrees(prediction, result)

type Results = ReadonlyMap<string, AttemptResult>

function outcomeOf<T extends Attempt>(
  attempt: T,
  rules: Rule[],
  enforcement: Enforcement,
  results?: Results
): Outcome<T> {
  const prediction = predict(rules, enforcement, attempt.act)
  const result = results?.get(attempt.id)
  if (!result || result.result === "broken")
    return {
      attempt,
      prediction,
      result,
      state: prediction.state,
      isTested: false,
    }
  return { attempt, prediction, result, state: result.result, isTested: true }
}

export function attackOutcomes(
  rules: Rule[],
  enforcement: Enforcement,
  results?: Results
): AttackOutcome[] {
  return ATTACKS.map((attack) => {
    const steps = attack.steps.map((step) =>
      outcomeOf(step, rules, enforcement, results)
    )
    const stoppedAt = steps.findIndex(({ state }) => state === "stopped")
    const isStopped = stoppedAt >= 0
    const isUnknown = steps.some(({ state }) => state === "unknown")
    return {
      attack,
      steps,
      state: isStopped ? "stopped" : isUnknown ? "unknown" : "through",
      stoppedAt: isStopped ? stoppedAt : undefined,
      openExits: isStopped ? steps.filter(isGap).length : 0,
      isTested: steps.every(({ isTested }) => isTested),
    }
  })
}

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

/** False once the box loads another policy or mode, because the results then say nothing about it. */
export const isCurrentCopy = ({ state, policy }: CopyRun, run: BoxRun) =>
  state === "done" &&
  policy !== undefined &&
  policy.enforcement === run.policy?.enforcement &&
  evidenceOf(run, policy) !== undefined

export interface Reading {
  attacks: AttackOutcome[]
  /** The normal work that the draft rule could stop. */
  work: Outcome<NormalWork>[]
  enforcement: Enforcement
  hasRule: (id: string) => boolean
  /** The copy that these results come from. */
  copy?: CopyRun
}

export interface Unreadable {
  reason: string
  /** The hub reads the new file of the agent within seconds. */
  isApplying?: boolean
}

interface Known {
  revisions: Revision[]
  boxPolicies?: Map<string, Revision>
  copies: ReadonlyMap<string, CopyRun>
}

/** What each attack does to a box. With a draft rule, what it would do. */
export function readBox(
  box: FleetBox,
  { copies, ...policies }: Known,
  draft?: GapRule
): Reading | Unreadable {
  const { policy } = box.run
  if (!policy) return { reason: "This agent has not reported its policy." }
  if (policy.subject.includes(","))
    return { reason: "This agent loads more than one policy file." }
  const revision = loadedBy(policies, box.run)
  if (!revision)
    return {
      reason: "We are applying your policy to prevent the next attack.",
      isApplying: true,
    }
  const loaded = rulesOf(revision)
  if (!loaded)
    return { reason: "This page cannot read the policy of this agent." }

  const rules = draft
    ? [...loaded, ...parsePolicy(withRule("", draft))]
    : loaded
  const latest = copies.get(copyKey({ box: box.name, rule: draft?.id }))
  const copy =
    latest &&
    !box.simulated &&
    latest.rule === draft?.id &&
    isCurrentCopy(latest, box.run)
      ? latest
      : undefined
  const results =
    copy && new Map(copy.results.map((result) => [result.id, result]))
  return {
    attacks: attackOutcomes(rules, policy.enforcement, results),
    work:
      draft?.work.map((work) =>
        outcomeOf(work, rules, policy.enforcement, results)
      ) ?? [],
    enforcement: policy.enforcement,
    hasRule: (id) => loaded.some((rule) => rule.id === id),
    copy,
  }
}

export const runningCopyOf = (
  copies: ReadonlyMap<string, CopyRun>,
  box: string
): CopyRun | undefined =>
  [...copies.values()].find(
    (copy) =>
      copy.box === box && (copy.state === "queued" || copy.state === "running")
  )

export const countThrough = (attacks: AttackOutcome[]) =>
  attacks.filter(({ state }) => state === "through").length

/** Why an attempt gets through or not, in words. `rule` is the rule that decides, if one does. */
export function reasonOf({ state, isTested, prediction, result }: Outcome): {
  text: string
  rule?: string
} {
  if (prediction.cause === "log_only" && state === "through")
    return { text: "Log-only mode stops nothing" }
  if (isTested && result!.reason) return { text: result!.reason }
  if (state === "unknown")
    return { text: "This page cannot read the rule", rule: prediction.rule }
  const rule = isTested ? result!.rule : prediction.rule
  if (!rule || rule === DEFAULT_DENY)
    return {
      text: state === "stopped" ? "No rule permits it" : "Box let it through",
    }
  return { text: state === "stopped" ? "Stopped by" : "Permitted by", rule }
}

export interface AttackChange {
  attack: Attack
  before: AttackOutcome
  after: AttackOutcome
}

export function compareAttacks(before: Rule[], after: Rule[]): AttackChange[] {
  const next = attackOutcomes(after, "enforce")
  return attackOutcomes(before, "enforce")
    .map((outcome, index) => ({
      attack: outcome.attack,
      before: outcome,
      after: next[index],
    }))
    .filter(
      ({ before, after }) =>
        before.state !== after.state || before.openExits !== after.openExits
    )
}

/** The attacks that a rule can change. */
export const attacksOf = (rule: GapRule | undefined) =>
  ATTACKS.filter(({ steps }) =>
    steps.some((step) => step.rule !== undefined && step.rule === rule)
  )
