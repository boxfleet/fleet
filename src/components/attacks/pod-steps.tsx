import { Check, CircleDashed } from "lucide-react"

import type { Moment } from "@/lib/attack-timeline"
import { cn } from "@/lib/utils"
import type { CopyRun } from "@/shared/types"

type State = [from: number, text: string, isGood?: boolean]

/** What Kubernetes starts, in its order. The numbers are the same as in the drawing. */
const ROWS: {
  kind: string
  name: (copy: CopyRun) => string
  states: State[]
}[] = [
  {
    kind: "Job",
    name: ({ job }) => job ?? "…",
    states: [[0.02, "Created", true]],
  },
  {
    kind: "Pod",
    name: ({ pod }) => pod ?? "…",
    states: [
      [0.06, "Pending"],
      [0.28, "Setup"],
      [0.5, "Starting"],
      [0.96, "Running", true],
    ],
  },
  {
    kind: "Setup container",
    name: () => "fake-addresses",
    states: [
      [0.28, "Running", true],
      [0.47, "Completed", true],
    ],
  },
  {
    kind: "Container",
    name: () => "fake-sites",
    states: [
      [0.5, "Starting"],
      [0.68, "Running", true],
    ],
  },
  {
    kind: "Container",
    name: () => "agent",
    states: [
      [0.72, "Starting"],
      [0.96, "Running", true],
    ],
  },
]

function Cell({
  kind,
  name,
  state,
}: {
  kind: string
  name: string
  state?: { text: string; isGood: boolean }
}) {
  const Icon = state?.isGood ? Check : CircleDashed
  return (
    <li
      className={cn(
        "min-w-36 flex-1 border-r px-4 py-3 transition last:border-r-0",
        !state && "opacity-40",
        state?.isGood && "bg-good/8"
      )}
    >
      <span className="block text-xs text-muted-foreground">{kind}</span>
      <span className="my-1 block truncate font-mono text-xs" title={name}>
        {name}
      </span>
      {state && (
        <span
          className={cn(
            "flex items-center gap-1.5 text-sm",
            state.isGood ? "text-good" : "text-wait"
          )}
        >
          <Icon aria-hidden className="size-3.5" /> {state.text}
        </span>
      )}
    </li>
  )
}

export const PodSteps = ({
  copy,
  moment: { clone, fence },
}: {
  copy: CopyRun
  moment: Moment
}) => (
  <ol
    aria-label="Start of the pod"
    className="flex min-h-33 shrink-0 items-stretch overflow-x-auto border-t"
  >
    {ROWS.map(({ kind, name, states }) => {
      const state = states.findLast(([from]) => clone >= from)
      return (
        <Cell
          key={name(copy) + kind}
          kind={kind}
          name={name(copy)}
          state={state && { text: state[1], isGood: state[2] ?? false }}
        />
      )
    })}
    <Cell
      kind="Box layer"
      name="The policy of the agent"
      state={
        fence > 0
          ? {
              text: fence > 0.85 ? "Closed" : "Closing",
              isGood: fence > 0.85,
            }
          : undefined
      }
    />
  </ol>
)
