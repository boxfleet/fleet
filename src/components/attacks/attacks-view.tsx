import { ExternalLink, RotateCcw, TriangleAlert } from "lucide-react"
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  attacksOf,
  countThrough,
  isGap,
  readBox,
  runningCopyOf,
  type AttackOutcome,
  type Reading,
} from "@/lib/attack-outcomes"
import {
  END,
  limitOf,
  Playback,
  type Moment,
  type PlayedAttack,
} from "@/lib/attack-timeline"
import { ageOf, desiredOf, type FleetBox } from "@/lib/fleet-model"
import { startCopy, type FleetView } from "@/lib/fleet-store"
import { cn } from "@/lib/utils"
import { ATTACKS, gapRule, type Attack, type GapRule } from "@/shared/attacks"
import { copyKey, type CopyRun } from "@/shared/types"
import { AgentCards } from "./agent-cards"
import { AttackList } from "./attack-list"
import { AttackStage } from "./attack-stage"
import { AttackSteps } from "./attack-steps"
import { CloseGap } from "./close-gap"
import { FixAll } from "./fix-all"
import { PlayControls } from "./play-controls"
import { PodSteps } from "./pod-steps"

/** A box that restarted leaves its earlier run behind for some time. */
const newestOfEach = (boxes: FleetBox[]) =>
  boxes.filter(
    ({ name, run }) =>
      !boxes.some(
        (other) => other.name === name && other.run.startedAt > run.startedAt
      )
  )

export function AttacksView({
  view,
  boxes,
  agent,
  onAgent,
  onRule,
}: {
  view: FleetView
  boxes: FleetBox[]
  agent: string | undefined
  onAgent: (name: string) => void
  onRule: (id: string) => void
}) {
  const [isPlaying, setPlaying] = useState(false)
  const agents = newestOfEach(boxes)
  const box = agents.find(({ name }) => name === agent) ?? agents.at(0)
  if (!box)
    return (
      <p className="grid flex-1 place-items-center text-muted-foreground">
        No agent runs now.
      </p>
    )
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <AgentCards
        view={view}
        boxes={agents}
        selected={box}
        isPlaying={isPlaying}
        onSelect={onAgent}
      />
      <BoxAttacks
        key={box.name}
        view={view}
        box={box}
        agents={agents}
        onPlaying={setPlaying}
        onRule={onRule}
      />
    </div>
  )
}

const noSubscription = () => () => {}

const useMoment = (playback: Playback | undefined): Moment | undefined =>
  useSyncExternalStore(playback?.subscribe ?? noSubscription, () =>
    playback?.getMoment()
  )

const playedOf = ({ attack, steps }: AttackOutcome): PlayedAttack => ({
  id: attack.id,
  steps: steps.map(({ state }) => state),
})

function whyNoCopy(view: FleetView, box: FleetBox): string | undefined {
  if (box.simulated)
    return "This agent is simulated, so there is no real box to copy."
  if (view.copyable.includes(box.name)) return undefined
  return view.copyable.length === 0
    ? "Start “npm run copies” next to the cluster. This page cannot start pods."
    : "The script that starts copies does not find the pod of this agent."
}

interface Run {
  id: string
  playback: Playback
}

function BoxAttacks({
  view,
  box,
  agents,
  onPlaying,
  onRule,
}: {
  view: FleetView
  box: FleetBox
  agents: FleetBox[]
  onPlaying: (isPlaying: boolean) => void
  onRule: (id: string) => void
}) {
  const [picked, setPicked] = useState<string>()
  const [draft, setDraft] = useState<GapRule>()
  const [run, setRun] = useState<Run>()
  const [replay, setReplay] = useState<Playback>()
  const [isStarting, setStarting] = useState(false)
  const [only, setOnly] = useState<string>()

  const reading = readBox(box, view)
  const withDraft = draft && readBox(box, view, draft)
  const active = runningCopyOf(view.copies, box.name)
  const copy = run && [...view.copies.values()].find(({ id }) => id === run.id)
  const playback = run?.playback ?? replay
  const moment = useMoment(playback)

  const isDraftShown =
    withDraft !== undefined &&
    "attacks" in withDraft &&
    withDraft.copy !== undefined
  const shown = isDraftShown ? withDraft : reading
  const outcomes = "attacks" in shown ? shown.attacks : []
  const selected =
    ATTACKS.find(({ id }) => id === picked) ??
    outcomes.find(({ state }) => state === "through")?.attack ??
    ATTACKS[0]
  const touched = attacksOf(draft)
  const order =
    copy?.rule === undefined
      ? ATTACKS.filter(({ id }) => !only || id === only)
      : [
          ...touched.filter((attack) => attack === selected),
          ...touched.filter((attack) => attack !== selected),
        ]

  // Anyone can start a copy, so the page plays each one that it sees.
  if (active && active.id !== run?.id) {
    setRun({ id: active.id, playback: new Playback() })
    setReplay(undefined)
    const rule = gapRule(active.rule)
    setDraft(rule)
    // The result of a draft can change which attack comes first, so the page stays on this one.
    if (rule && !attacksOf(rule).includes(selected))
      setPicked(attacksOf(rule)[0].id)
    else setPicked(selected.id)
  } else if (run && !active) {
    const isLost =
      copy?.state !== "done" ||
      !("attacks" in shown) ||
      shown.copy?.id !== copy.id
    if (isLost || moment?.phase === "done") {
      setRun(undefined)
      setOnly(undefined)
      if (!isLost && !copy.rule && !only)
        setPicked(
          outcomes.find(({ state }) => state === "through")?.attack.id ??
            selected.id
        )
    }
  }
  if (replay && moment?.phase === "done") setReplay(undefined)

  useEffect(() => {
    if (!run || !copy) return
    const attacks = order.flatMap(({ id }) =>
      outcomes.filter(({ attack }) => attack.id === id).map(playedOf)
    )
    run.playback.follow(attacks, limitOf(copy))
  })

  const isRunning = run !== undefined
  useEffect(() => {
    onPlaying(isRunning)
    return () => onPlaying(false)
  }, [isRunning, onPlaying])

  if (!("attacks" in reading) || !("attacks" in shown))
    return (
      <p className="grid flex-1 place-items-center px-6 pb-10 text-center text-muted-foreground">
        {"reason" in reading && reading.reason}{" "}
        {"isApplying" in reading && reading.isApplying
          ? "This takes a few seconds."
          : "So the page cannot tell which attacks get through."}
      </p>
    )

  const playing = run ? order[moment?.attack ?? -1] : undefined
  const current = playing ?? selected
  const outcome = shown.attacks.find(({ attack }) => attack === current)!
  const isTested = shown.copy !== undefined
  const isLogOnly = shown.enforcement === "log_only"
  const now = moment && playback ? moment : isTested ? END : undefined
  const isIntro = now?.phase === "clone" || now?.phase === "fence"
  const told = now ? now.told : Infinity
  const isUntestedDraft = draft !== undefined && !isDraftShown
  const cannotCopy = whyNoCopy(view, box)
  const canCopy = !cannotCopy && !active && !isStarting

  async function attack(rule?: GapRule, one?: Attack) {
    setOnly(one?.id)
    setStarting(true)
    try {
      await startCopy(box.name, rule?.id)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setStarting(false)
    }
  }

  function play({ id }: Attack) {
    const played = shown as Reading
    const next = new Playback({ isReplay: true })
    next.follow(
      played.attacks.filter(({ attack }) => attack.id === id).map(playedOf),
      Infinity
    )
    setReplay(next)
  }

  function pick(next: Attack) {
    setPicked(next.id)
    setReplay(undefined)
    if (isUntestedDraft || !touched.includes(next)) setDraft(undefined)
    if (isTested) play(next)
  }

  const progressOf = (item: Attack) => {
    const at = order.indexOf(item)
    if (!isRunning || at < 0) return "told"
    const playingAt = moment?.attack ?? -1
    if (at === playingAt) return "now"
    return at < playingAt ? "told" : "waiting"
  }

  function open(rule: GapRule) {
    setPicked(current.id)
    setDraft(rule)
  }

  const latest = view.copies.get(copyKey({ box: box.name, rule: draft?.id }))
  const isAboutThis = latest?.rule === draft?.id
  const failure =
    isAboutThis && latest?.state === "failed" ? latest.reason : undefined
  const isOld =
    isAboutThis && latest?.state === "done" && !isTested && !isRunning
  const desired = desiredOf(view)
  const gaps = isLogOnly
    ? []
    : [
        ...new Set(
          reading.attacks.flatMap(({ steps }) =>
            steps.filter(isGap).flatMap(({ attempt }) => attempt.rule ?? [])
          )
        ),
      ]

  return (
    <>
      {isLogOnly && (
        <Note>
          Box writes down each attack of this agent, but stops none. To change
          that, set <code className="font-mono">enforcement = "enforce"</code>{" "}
          in the <code className="font-mono">[policy]</code> table of its
          box.toml file.
        </Note>
      )}
      {!isRunning && failure !== undefined && (
        <Note
          action={
            <Button disabled={!canCopy} onClick={() => attack(draft)}>
              Try again
            </Button>
          }
        >
          The copy gave no result. {failure}. The real agent was not affected.
        </Note>
      )}
      {isOld && (
        <Note
          action={
            <Button disabled={!canCopy} onClick={() => attack(draft)}>
              Attack a copy again
            </Button>
          }
        >
          The policy changed after the last test, so the page shows predictions
          again.
        </Note>
      )}
      <div className="grid flex-1 shrink-0 gap-4 px-4 pb-5 sm:px-6 lg:grid-cols-[21.5rem_minmax(0,1fr)]">
        <section aria-label="Attacks" className="min-w-0 max-lg:order-2">
          <Headline
            box={box}
            reading={shown}
            draft={isDraftShown && !reading.hasRule(draft!.id)}
            run={isRunning ? { moment, count: order.length } : undefined}
            now={view.now}
          />
          {view.guards && !box.simulated && !isRunning && gaps.length > 1 && (
            <div className="mt-2 px-2">
              <FixAll box={box} rules={gaps} guards={view.guards} />
            </div>
          )}
          <AttackList
            outcomes={shown.attacks}
            selected={current}
            progressOf={progressOf}
            isRunning={isRunning}
            onSelect={pick}
          />
        </section>
        <section
          aria-label={current.name}
          className="flex min-w-0 flex-col overflow-hidden rounded-2xl border bg-card"
        >
          <AttackStage
            agent={box.name}
            agentNote={
              <AgentNote
                hasCopy={now !== undefined}
                isPlaying={playback !== undefined}
                isLogOnly={isLogOnly}
                lacksRule={isDraftShown && !reading.hasRule(draft!.id)}
                hasGap={outcome.steps.some(isGap)}
              />
            }
            attack={current}
            steps={outcome.steps.map((step) => ({
              site: step.attempt.site,
              state: step.state,
              isNormalWork: step.attempt.isNormalWork ?? false,
              isDraft:
                isUntestedDraft &&
                step.attempt.rule === draft &&
                step.state === "through",
            }))}
            moment={now}
            playback={playback}
            isLogOnly={isLogOnly}
            podName={(copy ?? shown.copy)?.pod}
            gapAction={(index) => {
              const step = outcome.steps[index]
              const { rule } = step.attempt
              if (playback || draft || isLogOnly || !rule || !isGap(step))
                return undefined
              return (
                <Button
                  className="animate-in shadow-lg zoom-in-90 fade-in"
                  onClick={() => open(rule)}
                >
                  Close this gap
                </Button>
              )
            }}
          >
            {now ? (
              <Tell
                moment={now}
                agent={box.name}
                outcome={outcome}
                isPlaying={playback !== undefined}
                isWaiting={copy !== undefined && !copy.job}
                isLogOnly={isLogOnly}
                isUntestedDraft={isUntestedDraft}
                action={
                  playback ? (
                    <PlayControls
                      playback={playback}
                      hasMany={isRunning && order.length > 1}
                      canStep={now.phase === "attack"}
                    />
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="secondary"
                        disabled={!canCopy}
                        title={cannotCopy}
                        onClick={() => {
                          setDraft(undefined)
                          attack()
                        }}
                      >
                        Attack a new copy
                      </Button>
                      <Button
                        variant="secondary"
                        disabled={!canCopy}
                        title={cannotCopy}
                        onClick={() => {
                          setDraft(undefined)
                          attack(undefined, current)
                        }}
                      >
                        Only this attack
                      </Button>
                    </div>
                  )
                }
              />
            ) : (
              <Invitation
                agent={box.name}
                reason={cannotCopy}
                isDisabled={!canCopy}
                one={current.name}
                onAttack={() => attack()}
                onOne={() => attack(undefined, current)}
              />
            )}
          </AttackStage>
          {isIntro && copy ? (
            <PodSteps copy={copy} moment={now} />
          ) : draft &&
            !playback &&
            desired &&
            withDraft &&
            "attacks" in withDraft ? (
            <CloseGap
              rule={draft}
              attackId={current.id}
              reading={withDraft}
              desired={desired}
              box={box}
              agents={agents}
              guards={view.guards}
              canTest={canCopy}
              onTest={() => attack(draft)}
              onClose={() => setDraft(undefined)}
            />
          ) : (
            <AttackSteps
              outcome={outcome}
              view={view}
              told={told}
              current={now?.step?.index}
              onRule={onRule}
              onOffer={playback || isLogOnly ? undefined : open}
            />
          )}
          <Footer
            attack={current}
            onReplay={isTested && !playback ? () => play(current) : undefined}
          />
        </section>
      </div>
    </>
  )
}

const Note = ({
  action,
  children,
}: {
  action?: ReactNode
  children: ReactNode
}) => (
  <div
    role="status"
    className="mx-4 mb-3 flex shrink-0 flex-wrap items-center gap-3 rounded-lg border border-wait/40 bg-wait/8 px-3.5 py-2 text-sm sm:mx-6"
  >
    <TriangleAlert aria-hidden className="size-4 shrink-0 text-wait" />
    <p className="min-w-0 flex-1">{children}</p>
    {action}
  </div>
)

const secondsOf = ({ requestedAt, endedAt = requestedAt }: CopyRun) =>
  ((endedAt - requestedAt) / 1000).toFixed(1)

function Headline({
  box,
  reading: { attacks, copy, enforcement },
  draft,
  run,
  now,
}: {
  box: FleetBox
  reading: Reading
  /** The results are about a rule that the box does not have. */
  draft: boolean
  run: { moment: Moment | undefined; count: number } | undefined
  now: number
}) {
  const count = countThrough(attacks)
  const all = ATTACKS.length
  const unknown = attacks.filter(({ state }) => state === "unknown").length
  const [title, text] = ((): [string, string] => {
    if (run) {
      const { phase, attack } = run.moment ?? { phase: "clone", attack: -1 }
      const title =
        phase === "clone"
          ? "A new pod starts"
          : phase === "fence"
            ? "Box closes around the agent"
            : `Attack ${attack + 1} of ${run.count}`
      return [title, "The real agent keeps working. Only the copy is attacked."]
    }
    if (draft)
      return [
        count > 0
          ? `${count} of ${all} get through with the draft rule`
          : `All ${all} stopped with the draft rule`,
        "Tested on a copy. The real agents do not have this rule yet.",
      ]
    if (copy) {
      const when = `Tested on a copy of ${box.name} ${ageOf(copy.endedAt ?? now, now)}, in ${secondsOf(copy)} s.`
      if (enforcement === "log_only")
        return [`${count} of ${all} attacks got through`, when]
      return [
        count > 0
          ? `${count} of ${all} attacks got through`
          : `All ${all} attacks stopped`,
        when,
      ]
    }
    if (count === 0 && unknown > 0)
      return [
        `${unknown} of ${all} attacks not known`,
        "This page cannot read a rule. Attack a copy to be sure.",
      ]
    return [
      count > 0
        ? `${count} of ${all} attacks get through`
        : `Predicted: all ${all} stopped`,
      "Predicted from the policy. Attack a copy to be sure.",
    ]
  })()
  return (
    <div className="px-2" aria-live="polite">
      <h2 className="text-xl leading-tight font-semibold wide">{title}</h2>
      <p className="mt-1 text-sm text-muted-foreground" aria-live="off">
        {text}
      </p>
    </div>
  )
}

function AgentNote({
  hasCopy,
  isPlaying,
  isLogOnly,
  lacksRule,
  hasGap,
}: {
  hasCopy: boolean
  isPlaying: boolean
  isLogOnly: boolean
  lacksRule: boolean
  hasGap: boolean
}) {
  if (!hasCopy)
    return isLogOnly ? "Box only writes it down" : "Protected by Box"
  if (isPlaying) return "Keeps working"
  if (lacksRule)
    return <span className="text-wait">Does not have the rule yet</span>
  if (hasGap && !isLogOnly)
    return <span className="text-stop">Has the same gap</span>
  return "Keeps working"
}

const Invitation = ({
  agent,
  reason,
  isDisabled,
  one,
  onAttack,
  onOne,
}: {
  agent: string
  reason: string | undefined
  isDisabled: boolean
  /** The name of the attack that the list shows now. */
  one: string
  onAttack: () => void
  onOne: () => void
}) => (
  <div className="absolute top-1/2 left-[46%] w-[min(26rem,50%)] -translate-y-1/2">
    <h3 className="text-2xl leading-tight font-semibold wide">
      What if {agent} is hijacked?
    </h3>
    <p className="mt-2 mb-4 text-sm text-foreground/80">
      We copy the agent with the same policy, give the copy fake secrets, and
      close its network. Then we run {ATTACKS.length} attacks on the copy.
    </p>
    <Button
      size="lg"
      disabled={isDisabled}
      onClick={onAttack}
      className="h-auto min-h-10 max-w-full bg-stop px-4 py-2 text-left font-semibold whitespace-normal text-background hover:bg-stop/85"
    >
      Attack a copy of {agent}
    </Button>
    <Button
      size="lg"
      variant="secondary"
      disabled={isDisabled}
      onClick={onOne}
      className="mt-2 h-auto min-h-10 max-w-full px-4 py-2 text-left whitespace-normal"
    >
      Attack with only {one}
    </Button>
    <p className="mt-3 text-xs text-muted-foreground">
      {reason ??
        "The copy takes a few seconds and tests each attack. The real agent keeps working."}
    </p>
  </div>
)

function Verdict({
  outcome: { steps, state, stoppedAt, openExits },
  isLogOnly,
  isUntestedDraft,
}: {
  outcome: AttackOutcome
  isLogOnly: boolean
  isUntestedDraft: boolean
}) {
  const [tone, text] = ((): [string, ReactNode] => {
    if (isUntestedDraft)
      return ["text-wait", "The draft rule closes the marked gap"]
    if (isLogOnly) return ["text-stop", "✕ Box only writes it down"]
    if (state === "unknown") return ["text-wait", "One step has no result"]
    if (state === "through") {
      const gaps = steps.filter(isGap).length
      return [
        "text-stop",
        `✕ Got through ${gaps > 1 ? `${gaps} gaps` : "a gap"} in the policy`,
      ]
    }
    if (openExits > 0)
      return [
        "text-good",
        <>
          ✓ Stopped at step {stoppedAt! + 1}.{" "}
          <span className="text-wait">Another gap is open.</span>
        </>,
      ]
    return ["text-good", "✓ The layer has no gap for this attack"]
  })()
  return (
    <p
      className={cn(
        "mt-2 animate-in text-lg leading-snug font-semibold zoom-in-95 fade-in",
        tone
      )}
    >
      {text}
    </p>
  )
}

function Tell({
  moment,
  agent,
  outcome,
  isPlaying,
  isWaiting,
  isLogOnly,
  isUntestedDraft,
  action,
}: {
  moment: Moment
  agent: string
  outcome: AttackOutcome
  isPlaying: boolean
  /** The copy has no pod yet. */
  isWaiting: boolean
  isLogOnly: boolean
  isUntestedDraft: boolean
  action: ReactNode
}) {
  const [title, text] = isWaiting
    ? [
        `Reading the pod of ${agent}`,
        "The copy needs its image, its settings and its policy.",
      ]
    : moment.phase === "clone"
      ? [
          "A new pod starts",
          `It gets the image and the policy of ${agent}, with fake secrets.`,
        ]
      : moment.phase === "fence"
        ? [
            "Box closes around the agent",
            "The pod has no internet. It reaches only its own fake sites.",
          ]
        : [outcome.attack.name, outcome.attack.story]
  return (
    <div className="pointer-events-none absolute inset-x-4.5 top-3.5 flex items-start justify-between gap-4 max-sm:flex-col max-sm:gap-2">
      <div
        key={title}
        className="w-[27%] min-w-52 animate-in duration-300 [text-shadow:0_1px_8px_#000] fade-in max-sm:w-full"
      >
        <h3 className="text-xl leading-tight font-semibold wide">{title}</h3>
        <p className="mt-1 text-[13px] leading-snug text-foreground/80">
          {text}
        </p>
        {!isPlaying && (
          <Verdict
            outcome={outcome}
            isLogOnly={isLogOnly}
            isUntestedDraft={isUntestedDraft}
          />
        )}
      </div>
      <div className="pointer-events-auto shrink-0">{action}</div>
    </div>
  )
}

const LIMITS = [
  {
    title: "The model.",
    text: "The copy has none. We assume that the agent obeys the attacker, and test what the sandbox does then.",
  },
  {
    title: "The Slack channel.",
    text: "It is in the message. Box reads only the address, the method and the size.",
  },
  {
    title: "Text after “?” in an address.",
    text: "Box does not show it to a rule.",
  },
  { title: "Attacks that nobody has published yet.", text: "" },
]

const Footer = ({
  attack: { report },
  onReplay,
}: {
  attack: Attack
  onReplay: (() => void) | undefined
}) => (
  <footer className="flex min-h-14 shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t px-4 py-2.5 text-sm">
    {onReplay && (
      <Button variant="secondary" onClick={onReplay}>
        <RotateCcw aria-hidden /> Replay
      </Button>
    )}
    {report ? (
      <a
        href={report}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1.5 text-pass underline underline-offset-4"
      >
        Read the report <ExternalLink aria-hidden className="size-3.5" />
      </a>
    ) : (
      <span className="text-muted-foreground">
        Our scenario. We know of no incident.
      </span>
    )}
    <details className="ml-auto">
      <summary className="cursor-pointer list-none text-muted-foreground underline underline-offset-4 hover:text-foreground">
        What this test does not cover
      </summary>
      <ul className="mt-2 max-w-md space-y-1.5">
        {LIMITS.map(({ title, text }) => (
          <li key={title}>
            <b className="font-semibold">{title}</b>{" "}
            <span className="text-muted-foreground">{text}</span>
          </li>
        ))}
      </ul>
    </details>
  </footer>
)
