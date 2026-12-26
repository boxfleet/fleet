import { Ban, CircleCheck, CircleHelp, TriangleAlert } from "lucide-react"
import type { ReactNode } from "react"

import { cn } from "@/lib/utils"
import type { Rule } from "@/shared/dogwood"
import {
  readPolicy,
  sentenceOf,
  serviceReach,
  type Reach,
  type ServiceReach,
} from "@/shared/policy-reading"
import { ServiceLogo } from "./marks"

const REACH: Record<Reach, string> = {
  allowed: "Allowed",
  blocked: "Blocked",
  connect_only: "Connection only",
  denied: "Not permitted",
}

export const reachLabel = (reach: Reach) => REACH[reach]

const hitsText = (hits: number) =>
  hits === 0
    ? "No hits"
    : `${hits.toLocaleString()} ${hits === 1 ? "hit" : "hits"}`

function isOpen(service: ServiceReach) {
  const reach = serviceReach(service)
  return reach === "allowed" || reach === "connect_only"
}

const RuleLink = ({
  id,
  onRule,
}: {
  id: string
  onRule: (id: string) => void
}) => (
  <button
    type="button"
    onClick={() => onRule(id)}
    className="rounded font-mono text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
  >
    {id}
  </button>
)

const Tiles = ({
  items,
  onRule,
}: {
  items: ServiceReach[]
  onRule: (id: string) => void
}) => (
  <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
    {items.map((item) => {
      const { service, hosts, exceptions } = item
      const reach = serviceReach(item)
      const rule = hosts.find((host) => host.reach === reach)?.rule
      return (
        <li
          key={service.id}
          className={cn(
            "flex gap-3 rounded-lg border bg-card p-3",
            reach === "blocked" && "border-stop/50"
          )}
        >
          <ServiceLogo
            service={service}
            className={cn(
              "size-6 shrink-0",
              !isOpen(item) && "opacity-50 grayscale"
            )}
          />
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="flex items-baseline justify-between gap-2 text-sm font-medium">
              {service.name}
              {reach === "connect_only" && (
                <span className="text-xs font-normal text-wait">
                  {REACH[reach]}
                </span>
              )}
            </p>
            <p className="text-xs break-words text-muted-foreground">
              {hosts.map(({ host }) => host).join(", ")}
            </p>
            {exceptions.map(({ rule: id, only }) => (
              <p key={id} className="flex gap-1.5 text-xs">
                <Ban aria-hidden className="mt-0.5 size-3 shrink-0 text-stop" />
                <button
                  type="button"
                  onClick={() => onRule(id)}
                  className="text-left underline-offset-4 hover:underline"
                >
                  Blocked when the {only.join(" and ")}
                </button>
              </p>
            ))}
            {rule && <RuleLink id={rule} onRule={onRule} />}
          </div>
        </li>
      )
    })}
  </ul>
)

export function PolicySummary({
  rules,
  hits,
  onRule,
}: {
  rules: Rule[]
  hits: Map<string, number>
  onRule: (id: string) => void
}) {
  const { services, others, unread, overridden } = readPolicy(rules)
  const open = services.filter(isOpen)
  const closed = services.filter((service) => !isOpen(service))

  return (
    <div className="min-h-0 flex-1 space-y-7 overflow-auto pr-1 pb-6">
      {unread.length > 0 && (
        <Notice icon={<CircleHelp aria-hidden className="size-4 text-wait" />}>
          <p className="font-medium">
            This summary leaves out {unread.length}{" "}
            {unread.length === 1 ? "rule" : "rules"} that it cannot read.
          </p>
          <p className="text-muted-foreground">
            Read them in the source, because they can change what is allowed
            below: {unread.map(({ id }) => id).join(", ")}.
          </p>
        </Notice>
      )}
      {overridden.length > 0 && (
        <Notice
          icon={<TriangleAlert aria-hidden className="size-4 text-wait" />}
        >
          {[...new Set(overridden.map(({ forbid }) => forbid))].map(
            (forbid) => {
              const closed = overridden.filter((o) => o.forbid === forbid)
              const [{ host, permit }] = closed
              return (
                <p key={forbid}>
                  {closed.length === 1 ? (
                    <>
                      <span className="font-medium">{host}</span> is permitted
                      by <RuleLink id={permit} onRule={onRule} />, but{" "}
                      <RuleLink id={forbid} onRule={onRule} /> overrides it.
                    </>
                  ) : (
                    <>
                      <RuleLink id={forbid} onRule={onRule} /> overrides the
                      permits of {closed.length} hosts:{" "}
                      <span className="font-medium">
                        {closed.map(({ host }) => host).join(", ")}
                      </span>
                      .
                    </>
                  )}
                </p>
              )
            }
          )}
        </Notice>
      )}
      <Section
        title="Agents can reach"
        empty="No rule permits a host, so agents reach nothing."
      >
        {open.length > 0 && <Tiles items={open} onRule={onRule} />}
      </Section>
      {closed.length > 0 && (
        <Section title="Agents cannot reach">
          <Tiles items={closed} onRule={onRule} />
        </Section>
      )}
      <Section title="Files, commands and addresses" empty="No rules.">
        {others.length > 0 && (
          <ul className="divide-y rounded-lg border bg-card">
            {others.map((rule) => (
              <li
                key={rule.from}
                className="flex items-center gap-3 px-3 py-2.5 text-sm"
              >
                {rule.effect === "permit" ? (
                  <CircleCheck
                    aria-hidden
                    className="size-4 shrink-0 text-good"
                  />
                ) : (
                  <Ban aria-hidden className="size-4 shrink-0 text-stop" />
                )}
                <span className="min-w-0 flex-1">{sentenceOf(rule)}</span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {hitsText(hits.get(rule.id) ?? 0)}
                </span>
                <RuleLink id={rule.id} onRule={onRule} />
              </li>
            ))}
          </ul>
        )}
      </Section>
      <p className="text-sm text-muted-foreground">
        Box denies everything else.
      </p>
    </div>
  )
}

function Notice({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex gap-3 rounded-lg border border-wait/40 bg-wait/5 p-3 text-sm">
      <span className="mt-0.5">{icon}</span>
      <div className="space-y-1">{children}</div>
    </div>
  )
}

function Section({
  title,
  empty,
  children,
}: {
  title: string
  empty?: string
  children: ReactNode
}) {
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      {children || <p className="text-sm text-muted-foreground">{empty}</p>}
    </section>
  )
}
