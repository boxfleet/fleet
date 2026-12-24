import { useMemo, useState } from "react"

import { CoverageBar } from "@/components/fleet/coverage-bar"
import { DenialStrip } from "@/components/fleet/denial-strip"
import { DetailSheet, type Selection } from "@/components/fleet/detail-sheet"
import { FleetTable } from "@/components/fleet/fleet-table"
import { LiveMap } from "@/components/fleet/live-map"
import { PolicyView } from "@/components/fleet/policy-view"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { boxesOf, desiredOf } from "@/lib/fleet-model"
import { useFleet } from "@/lib/fleet-store"

export default function App() {
  const view = useFleet()
  const [selection, setSelection] = useState<Selection>()
  const boxes = useMemo(() => boxesOf(view), [view])
  const live = boxes.filter((box) => box.coverage !== "ended")
  const simulated = live.filter((box) => box.simulated).length
  const openBox = (runId: string) => setSelection({ kind: "box", runId })

  return (
    <Tabs
      defaultValue="live"
      className="flex min-h-dvh flex-col gap-0 lg:h-dvh"
    >
      <header className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b px-4 py-3 sm:px-6">
        <h1 className="text-lg font-semibold wide">Strands Fleet</h1>
        <TabsList>
          <TabsTrigger value="live">Live</TabsTrigger>
          <TabsTrigger value="fleet">Fleet</TabsTrigger>
          <TabsTrigger value="policy">Policy</TabsTrigger>
        </TabsList>
        {simulated > 0 && (
          <Badge variant="outline">
            {simulated === live.length
              ? "Simulated fleet"
              : `${simulated} simulated`}
          </Badge>
        )}
        {view.loaded && !view.connected && (
          <Badge variant="destructive">Reconnecting to the hub</Badge>
        )}
        <div className="ml-auto">
          <CoverageBar boxes={boxes} />
        </div>
      </header>

      {boxes.length === 0 ? (
        <Empty connected={view.connected} />
      ) : (
        <>
          <TabsContent
            value="live"
            className="flex min-h-0 flex-1 flex-col overflow-y-auto"
          >
            <LiveMap
              view={view}
              boxes={boxes}
              desired={desiredOf(view)}
              onBox={openBox}
              onDestination={(id) => setSelection({ kind: "destination", id })}
              onDecision={(decision) =>
                setSelection({ kind: "decision", decision })
              }
            />
            <DenialStrip
              view={view}
              onDecision={(decision) =>
                setSelection({ kind: "decision", decision })
              }
            />
          </TabsContent>
          <TabsContent value="fleet" className="flex min-h-0 flex-1 flex-col">
            <FleetTable view={view} boxes={boxes} onBox={openBox} />
          </TabsContent>
          <TabsContent value="policy" className="flex min-h-0 flex-1 flex-col">
            <PolicyView view={view} boxes={boxes} />
          </TabsContent>
        </>
      )}
      <DetailSheet
        view={view}
        boxes={boxes}
        selection={selection}
        onSelect={setSelection}
      />
    </Tabs>
  )
}

function Empty({ connected }: { connected: boolean }) {
  return (
    <main className="grid flex-1 place-items-center px-6">
      <div className="max-w-xl space-y-3">
        <h2 className="text-2xl font-semibold wide">
          {connected ? "No box reports yet" : "Connecting to the hub"}
        </h2>
        {connected && (
          <>
            <p className="text-muted-foreground">
              Add this table to a box.toml file, then start the box.
            </p>
            <pre className="rounded-lg border bg-card p-4 font-mono text-sm">{`[telemetry.fleet]
kind        = "otlp"
destination = "http://127.0.0.1:4318"`}</pre>
          </>
        )}
      </div>
    </main>
  )
}
