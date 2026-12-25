import {
  FileQuestion,
  Route,
  ShieldAlert,
  Unplug,
  type LucideIcon,
} from "lucide-react"

import type { FindingKind } from "@/shared/types"

export const KINDS: Record<
  FindingKind,
  { title: string; meaning: string; icon: LucideIcon; tone: string }
> = {
  after_denial: {
    title: "Sent after a denial",
    meaning: "Box denied these requests, but the sensor saw data leave.",
    icon: ShieldAlert,
    tone: "text-stop",
  },
  direct: {
    title: "Outside Box",
    meaning:
      "A process other than Box made these connections, so no policy checked them.",
    icon: Route,
    tone: "text-stop",
  },
  blocked_host: {
    title: "Still open to a blocked host",
    meaning:
      "The newest policy blocks these hosts, but the box still permits them. A box loads a policy only when it starts.",
    icon: Unplug,
    tone: "text-wait",
  },
  unrecorded: {
    title: "No decision",
    meaning:
      "Box sent this data, but the hub has no decision that explains it. The box can have no working telemetry, or this can be traffic of Box itself, such as telemetry to another collector.",
    icon: FileQuestion,
    tone: "text-wait",
  },
}
