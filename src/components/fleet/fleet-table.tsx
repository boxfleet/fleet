import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { ageOf, desiredFor, type FleetBox } from "@/lib/fleet-model"
import { countThrough, readBox } from "@/lib/attack-outcomes"
import type { FleetView } from "@/lib/fleet-store"
import { evidenceOf } from "@/shared/coverage"
import { AGENTS } from "@/shared/services"
import { AgentLogo, CoverageMark } from "./marks"

const PROOF = { digest: "Hash", file_name: "File name" }

export function FleetTable({
  view,
  boxes,
  onBox,
}: {
  view: FleetView
  boxes: FleetBox[]
  onBox: (runId: string) => void
}) {
  return (
    <div className="flex-1 overflow-auto px-4 py-4 sm:px-6">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Box</TableHead>
            <TableHead>Agent</TableHead>
            <TableHead>Group</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Loaded policy</TableHead>
            <TableHead>Proof</TableHead>
            <TableHead className="text-right">
              Attacks that get through
            </TableHead>
            <TableHead className="text-right">Permitted</TableHead>
            <TableHead className="text-right">Denied</TableHead>
            <TableHead className="text-right">Last record</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {boxes.map((box) => {
            const desired = desiredFor(view, box.run.boxName)
            const evidence = desired && evidenceOf(box.run, desired)
            const reading = readBox(box, view)
            return (
              <TableRow key={box.run.runId}>
                <TableCell>
                  <button
                    type="button"
                    onClick={() => onBox(box.run.runId)}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {box.name}
                  </button>
                </TableCell>
                <TableCell>
                  <span className="flex items-center gap-2">
                    <AgentLogo agent={box.agent} className="size-4" />{" "}
                    {AGENTS[box.agent].name}
                  </span>
                </TableCell>
                <TableCell>{box.group}</TableCell>
                <TableCell>
                  <CoverageMark coverage={box.coverage} />
                </TableCell>
                <TableCell className="font-mono text-xs">
                  {box.run.policy?.subject ?? "Not reported"}
                </TableCell>
                <TableCell>{evidence ? PROOF[evidence] : "None"}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {"reason" in reading
                    ? "Not known"
                    : `${countThrough(reading.attacks)} of ${reading.attacks.length}, ${reading.copy ? "tested" : "predicted"}`}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {box.run.permits}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {box.run.denies}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {ageOf(box.run.lastSeenAt, view.now)}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}
