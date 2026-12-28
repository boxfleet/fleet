import { ArrowRight, CircleHelp, DoorClosed, RotateCcw, X } from "lucide-react"
import { motion, useReducedMotion } from "motion/react"

import { AgentLogo, serviceById, ServiceLogo } from "@/components/fleet/marks"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import {
  changesOf,
  tallyOf,
  type Change,
  type ReplayCall,
} from "@/shared/replay"
import type { ReplayBox } from "./replay-stage"

const EARLIER_POLICY = "the baseline does not give the recorded verdict"

const count = (amount: number, one: string, many = `${one}s`) =>
  `${amount.toLocaleString()} ${amount === 1 ? one : many}`

const namesOf = (apps: string[]) =>
  apps.map((app) => serviceById(app).name).join(", ")

export function ReplayVerdict({
  calls,
  boxes,
  unused,
  rev,
  canSwitch,
  onKeep,
  onAgain,
  onClose,
  onUse,
  useLabel,
}: {
  calls: ReplayCall[]
  boxes: ReplayBox[]
  unused: string[]
  /** The revision of the fleet policy, or `undefined` for another policy. */
  rev: number | undefined
  /** The person can switch apps off in this replay. */
  canSwitch: boolean
  /** Absent for an app that this replay cannot bring back. */
  onKeep: (app: string) => (() => void) | undefined
  onAgain: () => void
  onClose: () => void
  onUse: () => void
  useLabel: string
}) {
  const still = useReducedMotion() ?? false
  const tally = tallyOf(calls)
  const losses = changesOf(calls, "breaks")
  const gains = changesOf(calls, "opens")
  const doubts = changesOf(calls, "unsure")
  const losers = new Set(losses.map(({ boxName }) => boxName)).size
  const isEarlier = calls.some(({ kind }) => kind.unsure === EARLIER_POLICY)

  return (
    <motion.section
      role="status"
      aria-label="Result"
      initial={still ? false : { opacity: 0, y: 28, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 12 }}
      transition={{ type: "spring", stiffness: 240, damping: 26 }}
      className="pointer-events-auto relative flex max-h-full w-full max-w-xl flex-col gap-4 overflow-auto rounded-2xl border bg-popover p-5 shadow-2xl shadow-black/60"
    >
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Close the result"
        className="absolute top-3 right-3"
        onClick={onClose}
      >
        <X aria-hidden />
      </Button>
      <div className="pr-8">
        <h3
          className={cn(
            "text-2xl leading-tight font-semibold text-balance wide",
            losers > 0 ? "text-stop" : "text-good"
          )}
        >
          {losers > 0
            ? `${losers} of ${count(boxes.length, "agent")} would lose access`
            : "No agent would lose access"}
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {losers > 0
            ? `The new policy stops ${count(tally.breaks, "call")} that worked. ${count(tally.works, "call")} still ${tally.works === 1 ? "works" : "work"}.`
            : `All ${count(tally.works, "call")} that worked still ${tally.works === 1 ? "works" : "work"}.`}
        </p>
      </div>

      {losses.length > 0 && (
        <ul className="divide-y rounded-lg border">
          {losses.map((loss, index) => (
            <Row
              key={`${loss.boxName} ${loss.app}`}
              change={loss}
              boxes={boxes}
              index={index}
              verb="loses"
              onKeep={onKeep(loss.app)}
            />
          ))}
        </ul>
      )}
      {gains.length > 0 && (
        <ul className="divide-y rounded-lg border">
          {gains.map((gain, index) => (
            <Row
              key={`${gain.boxName} ${gain.app}`}
              change={gain}
              boxes={boxes}
              index={index}
              verb="can now reach"
            />
          ))}
        </ul>
      )}
      {unused.length > 0 && (
        <p className="flex gap-2.5 text-sm">
          <DoorClosed
            aria-hidden
            className="mt-0.5 size-4 shrink-0 text-good"
          />
          <span>
            <span className="font-medium">
              It closes {count(unused.length, "unused host")}.
            </span>{" "}
            {unused.join(", ")} {unused.length === 1 ? "is" : "are"} open today,
            and no agent called {unused.length === 1 ? "it" : "them"}.
          </span>
        </p>
      )}
      {doubts.length > 0 && (
        <p className="flex gap-2.5 text-sm">
          <CircleHelp
            aria-hidden
            className="mt-0.5 size-4 shrink-0 text-wait"
          />
          <span>
            <span className="font-medium">
              {count(tally.unsure, "call")} to{" "}
              {namesOf([...new Set(doubts.map(({ app }) => app))])}{" "}
              {tally.unsure === 1 ? "is" : "are"} not certain.
            </span>{" "}
            {isEarlier
              ? `The box ran ${rev === undefined ? "an older policy" : `a policy older than r${rev}`} at that time.`
              : "The result depends on something that Box does not record."}
          </span>
        </p>
      )}
      {canSwitch && losses.length === 0 && (
        <p className="text-sm text-muted-foreground">
          Switch an app off to see which agents need it.
        </p>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onAgain}>
          <RotateCcw aria-hidden /> Play again
        </Button>
        <Button onClick={onUse}>
          {useLabel} <ArrowRight aria-hidden />
        </Button>
      </div>
    </motion.section>
  )
}

function Row({
  change: { boxName, app, calls, methods },
  boxes,
  index,
  verb,
  onKeep,
}: {
  change: Change
  boxes: ReplayBox[]
  index: number
  verb: string
  onKeep?: () => void
}) {
  const box = boxes.find((one) => one.boxName === boxName)
  const service = serviceById(app)
  return (
    <motion.li
      initial={{ opacity: 0, x: -12 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ delay: 0.2 + index * 0.08 }}
      className="flex items-center gap-3 px-3 py-2 text-sm"
    >
      <AgentLogo agent={box?.agent ?? "custom"} className="shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="font-medium">{box?.name ?? boxName}</span>
          <span className="text-muted-foreground">{verb}</span>
          <ServiceLogo service={service} className="size-4" />
          <span className="font-medium">{service.name}</span>
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {methods.length > 0
            ? count(calls, `${methods.join(" and ")} call`)
            : count(calls, "connection")}
        </span>
      </span>
      {onKeep && (
        <Button variant="outline" size="sm" onClick={onKeep}>
          Keep {service.name}
        </Button>
      )}
    </motion.li>
  )
}
