import type { ReactElement, ReactNode } from "react"
import { ExternalLink } from "lucide-react"

import {
  PreviewCard,
  PreviewCardContent,
  PreviewCardTrigger,
} from "@/components/ui/preview-card"
import type { Attack } from "@/shared/attacks"
import { AttackLogo } from "./attack-logo"

const siteOf = (report: string) =>
  new URL(report).hostname.replace(/^www\./, "")

/** A card that says what an attack is, when the pointer or the focus is on `render`. */
export function AttackHint({
  attack,
  render,
  side,
  children,
}: {
  attack: Attack
  render: ReactElement
  side?: "left" | "right"
  children: ReactNode
}) {
  return (
    <PreviewCard>
      <PreviewCardTrigger render={render} delay={250} closeDelay={150}>
        {children}
      </PreviewCardTrigger>
      <PreviewCardContent side={side}>
        <div className="mb-2 flex items-center gap-2.5">
          <AttackLogo attack={attack} />
          <div className="min-w-0">
            <div className="text-sm font-semibold">{attack.name}</div>
            <div className="text-xs text-muted-foreground">
              {attack.kind}
              {attack.when && ` · ${attack.when}`}
            </div>
          </div>
        </div>
        <div className="mb-1 text-[0.6875rem] tracking-wider text-muted-foreground uppercase">
          In simple words
        </div>
        <p className="text-sm leading-normal">{attack.plain}</p>
        <div className="mt-2.5 border-t pt-2 text-xs text-muted-foreground">
          {attack.report ? (
            <>
              Source:{" "}
              <a
                href={attack.report}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-foreground underline underline-offset-4"
              >
                {siteOf(attack.report)}
                <ExternalLink className="size-3" />
              </a>
            </>
          ) : (
            "Our own scenario. No public report."
          )}
        </div>
      </PreviewCardContent>
    </PreviewCard>
  )
}
