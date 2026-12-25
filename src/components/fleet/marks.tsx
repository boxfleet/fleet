import {
  Ban,
  Bot,
  CircleCheck,
  CircleDashed,
  CircleSlash,
  CircleX,
  Eye,
  CircleHelp,
  Globe,
  Lock,
  LockOpen,
  ShieldX,
  Terminal,
  Waypoints,
  type LucideIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import { COVERAGE_LABEL, LOCAL_ID } from "@/lib/fleet-model"
import type { PathState } from "@/shared/attack-paths"
import type { Coverage } from "@/shared/coverage"
import { AGENTS, SERVICES, type Service } from "@/shared/services"
import type { AgentKind, Decision } from "@/shared/types"

const COVERAGE_MARK: Record<Coverage, { icon: LucideIcon; tone: string }> = {
  enforced: { icon: CircleCheck, tone: "text-good" },
  pending: { icon: CircleDashed, tone: "text-wait" },
  log_only: { icon: Eye, tone: "text-wait" },
  refused: { icon: ShieldX, tone: "text-stop" },
  silent: { icon: CircleSlash, tone: "text-muted-foreground" },
  ended: { icon: CircleX, tone: "text-muted-foreground" },
}

export function CoverageMark({
  coverage,
  className,
}: {
  coverage: Coverage
  className?: string
}) {
  const { icon: Icon, tone } = COVERAGE_MARK[coverage]
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 align-middle whitespace-nowrap",
        className
      )}
    >
      <Icon
        aria-hidden
        className={cn(
          "size-3.5 shrink-0",
          tone,
          coverage === "pending" && "animate-spin [animation-duration:3s]"
        )}
      />
      {COVERAGE_LABEL[coverage]}
    </span>
  )
}

export function AgentLogo({
  agent,
  className,
}: {
  agent: AgentKind
  className?: string
}) {
  const { logo } = AGENTS[agent]
  if (logo)
    return (
      <img
        src={`/logos/${logo}.svg`}
        alt=""
        className={cn("size-5", className)}
      />
    )
  const Icon = agent === "strands" ? Waypoints : Bot
  return <Icon aria-hidden className={cn("size-5", className)} />
}

export function ServiceLogo({
  service,
  className,
}: {
  service: Service
  className?: string
}) {
  if (service.id === LOCAL_ID) {
    return <Terminal aria-hidden className={cn("size-5", className)} />
  }
  if (service.logo) {
    return (
      <img
        src={`/logos/${service.logo}.svg`}
        alt=""
        className={cn(
          "size-5 object-contain",
          service.invertLogo && "invert",
          className
        )}
      />
    )
  }
  // An unknown host never leaves this page to look for a picture.
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-5 place-items-center text-sm font-semibold uppercase",
        className
      )}
    >
      {service.name.match(/[a-z0-9]/i)?.[0] ?? <Globe className="size-4" />}
    </span>
  )
}

const COMMAND_LOGOS = new Set(["git", "docker", "python", "npm"])

export function DecisionLogo({
  decision,
  service,
}: {
  decision: Decision
  service: Service
}) {
  if (decision.command && COMMAND_LOGOS.has(decision.command)) {
    return (
      <img src={`/logos/${decision.command}.svg`} alt="" className="size-5" />
    )
  }
  return <ServiceLogo service={service} />
}

export function VerdictMark({
  decision,
  className,
}: {
  decision: Decision
  className?: string
}) {
  const [Icon, tone, label] =
    decision.verdict === "permit"
      ? ([CircleCheck, "text-pass", "Permitted"] as const)
      : decision.enforced
        ? ([Ban, "text-stop", "Denied"] as const)
        : ([Eye, "text-wait", "Would deny"] as const)
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 align-middle whitespace-nowrap",
        className
      )}
    >
      <Icon aria-hidden className={cn("size-3.5", tone)} />
      {label}
    </span>
  )
}

const PATH_MARK: Record<
  PathState,
  { icon: LucideIcon; tone: string; label: string }
> = {
  open: { icon: LockOpen, tone: "text-stop", label: "Open" },
  stopped: { icon: Lock, tone: "text-good", label: "Stopped" },
  unknown: { icon: CircleHelp, tone: "text-wait", label: "Unknown" },
}

export const pathLabel = (state: PathState) => PATH_MARK[state].label

export function PathMark({
  state,
  className,
}: {
  state: PathState
  className?: string
}) {
  const { icon: Icon, tone, label } = PATH_MARK[state]
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 align-middle whitespace-nowrap",
        className
      )}
    >
      <Icon aria-hidden className={cn("size-3.5 shrink-0", tone)} />
      {label}
    </span>
  )
}

/** Marks a result that this page calculated and that no box tried. */
export const PredictedBadge = () => (
  <span className="inline-flex h-5 items-center rounded-full border border-dashed border-wait/70 px-2 text-xs font-medium text-wait">
    Predicted
  </span>
)

export const LOCAL_SERVICE: Service = {
  id: LOCAL_ID,
  name: "Files and shell",
  domains: [],
}

export const serviceById = (id: string): Service =>
  id === LOCAL_ID
    ? LOCAL_SERVICE
    : (SERVICES.find((service) => service.id === id) ?? {
        id,
        name: id,
        domains: [id],
      })
