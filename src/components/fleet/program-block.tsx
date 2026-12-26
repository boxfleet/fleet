import { Ban, Undo2 } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { publishPolicy } from "@/lib/fleet-store"
import { blockProgram, unblockProgram } from "@/shared/policy"

/** Publishes a policy that stops Box from starting a program, or takes that rule out again. */
export function ProgramBlock({
  program,
  base,
  isBlocked,
}: {
  program: string
  base: string
  isBlocked: boolean
}) {
  const [asks, setAsks] = useState(false)
  const [busy, setBusy] = useState(false)
  const name = program.slice(program.lastIndexOf("/") + 1)

  async function publish(
    edit: (base: string, program: string) => string,
    note: string,
    result: string
  ) {
    setBusy(true)
    try {
      const { rev } = await publishPolicy(edit(base, program), note)
      toast(`Policy r${rev} published. ${result}`)
      setAsks(false)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (isBlocked)
    return (
      <Button
        size="sm"
        variant="secondary"
        disabled={busy}
        onClick={() =>
          publish(
            unblockProgram,
            `Unblock ${program}`,
            "Restart the boxes to load it."
          )
        }
      >
        <Undo2 aria-hidden /> Remove the block
      </Button>
    )
  if (!asks)
    return (
      <Button size="sm" variant="secondary" onClick={() => setAsks(true)}>
        <Ban aria-hidden /> Block in policy
      </Button>
    )
  return (
    <div
      role="region"
      aria-label={`Block ${name}`}
      className="col-span-full flex flex-wrap items-center gap-x-4 gap-y-2 justify-self-stretch! rounded-lg border border-stop/60 bg-stop/10 px-3 py-2 text-left"
    >
      <p className="min-w-60 flex-1 text-sm">
        <span className="font-semibold">
          Box will refuse to start {name}, in every box.
        </span>{" "}
        A box loads the rule when it restarts. A block of the address does not
        help, because this program does not go through Box.
      </p>
      <span className="flex gap-2">
        <Button size="sm" variant="ghost" onClick={() => setAsks(false)}>
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={busy}
          onClick={() =>
            publish(
              blockProgram,
              `Block ${program}`,
              "Restart the boxes to load it."
            )
          }
        >
          <Ban aria-hidden /> Block {name}
        </Button>
      </span>
    </div>
  )
}
