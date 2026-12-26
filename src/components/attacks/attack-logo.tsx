import { cn } from "@/lib/utils"
import type { Attack } from "@/shared/attacks"

export const AttackLogo = ({
  attack: { logo },
  className,
}: {
  attack: Attack
  className?: string
}) => (
  <span
    className={cn(
      "grid size-8 shrink-0 place-items-center rounded-lg bg-foreground/8",
      className
    )}
  >
    <img
      src={`/logos/${logo}.svg`}
      alt=""
      className="size-3/5 object-contain"
    />
  </span>
)
