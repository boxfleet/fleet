import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { ageOf, desiredOf, type FleetBox } from "@/lib/fleet-model"
import { needsAttention, pathsOf } from "@/lib/box-paths"
import type { FleetView } from "@/lib/fleet-store"
import { verdictOf } from "@/shared/attack-paths"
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
  const desired = desiredOf(view)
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
              Paths to check, predicted
            </TableHead>
            <TableHead className="text-right">Permitted</TableHead>
            <TableHead className="text-right">Denied</TableHead>
            <TableHead className="text-right">Last record</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {boxes.map((box) => {
            const evidence = desired && evidenceOf(box.run, desired)
            const paths = pathsOf(box.run, view.revisions)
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
                  {"reason" in paths
                    ? "Unknown"
                    : paths.predictions.map(verdictOf).filter(needsAttention)
                        .length}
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
