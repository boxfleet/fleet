import { Box, FlaskConical, Map as MapIcon } from "lucide-react"
import { AnimatePresence } from "motion/react"
import { lazy, Suspense, useEffect, useMemo, useState } from "react"
import { toast } from "sonner"

import { AttacksView } from "@/components/attacks/attacks-view"
import { AttackMenu } from "@/components/fleet/attack-menu"
import { BlockPreview } from "@/components/fleet/block-preview"
import { BlockedView } from "@/components/fleet/blocked-view"
import { CoverageBar } from "@/components/fleet/coverage-bar"
import { DetailSheet, type Selection } from "@/components/fleet/detail-sheet"
import { FilterBar } from "@/components/fleet/filter-bar"
import { FleetTable } from "@/components/fleet/fleet-table"
import { LiveMap } from "@/components/fleet/live-map"
import { ObservedView } from "@/components/fleet/observed-view"
import { PolicyView } from "@/components/fleet/policy-view"
import { SceneBoundary } from "@/components/fleet/scene-boundary"
import { StoryBar, StoryCaption, StoryPanel } from "@/components/fleet/story"
import { ReplayView } from "@/components/replay/replay-view"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  accepts,
  NO_FILTER,
  toggled,
  usePlace,
  type Filter,
  type Tab,
} from "@/lib/filter"
import { isCurrent } from "@/lib/evidence"
import { boxesOf, desiredOf, type FleetBox } from "@/lib/fleet-model"
import { useFleet } from "@/lib/fleet-store"
import { flowsOf } from "@/lib/flows"
import { castOf, useStory } from "@/lib/story"
import { cn } from "@/lib/utils"
import { TREND_MINUTES, totalAt } from "@/shared/trend"
import { at, MANAGE } from "@/lib/base"

const FleetScene = lazy(() => import("@/components/scene/fleet-scene"))

export default function App() {
  const view = useFleet()
  const [{ tab, scene, filter: chosenFilter, agent }, go] = usePlace()
  const [selection, setSelection] = useState<Selection>()
  const [slots, setSlots] = useState<string[]>([])
  const [preview, setPreview] = useState<string>()
  const [rule, setRule] = useState<string>()
  const [isCameraFree, setCameraFree] = useState(false)
  const [draft, setDraft] = useState<string>()
  const { story, player, play, end } = useStory(toast.error)

  const boxes = useMemo(() => boxesOf(view), [view])
  const flows = useMemo(() => flowsOf(view, boxes), [view, boxes])
  const live = useMemo(
    () => boxes.filter((box) => box.coverage !== "ended"),
    [boxes]
  )
  const simulated = live.filter((box) => box.simulated).length
  const recentlyBlocked = [...view.denials.values()].filter(
    ({ trend }) => totalAt(trend, view.now) > 0
  ).length

  const currentFindings = [...view.findings.values()].filter((finding) =>
    isCurrent(finding, view, boxes)
  ).length

  const previewBlock = (app: string) => {
    setSelection(undefined)
    setPreview(app)
    go({ tab: "live", scene: false })
  }
  const setFilter = (next: Filter) => go({ filter: next })
  const openBox = (runId: string) => setSelection({ kind: "box", runId })
  const openApp = (id: string) => setSelection({ kind: "destination", id })
  const showRule = (id: string) => {
    setSelection(undefined)
    setRule(id)
    go({ tab: "policy" })
  }

  useEffect(() => {
    if (!player) return
    const control = (event: KeyboardEvent) => {
      if (event.key === "Escape") return setCameraFree(true)
      const isOnControl =
        event.target instanceof Element &&
        event.target.closest("button, a, input, textarea, [role=dialog]")
      if (isOnControl || event.defaultPrevented) return
      if (event.key === " ") player.toggle()
      else if (event.key === "ArrowRight") player.next()
      else if (event.key === "ArrowLeft") player.previous()
      else return
      event.preventDefault()
    }
    window.addEventListener("keydown", control)
    return () => window.removeEventListener("keydown", control)
  }, [player])

  function attack(box: FleetBox) {
    setPreview(undefined)
    setCameraFree(false)
    play(castOf(boxes, box))
  }

  const filter = useMemo(
    () =>
      story
        ? {
            ...NO_FILTER,
            boxes:
              story.phase === "verdict"
                ? story.scenes.map(({ box }) => box)
                : [story.scenes[story.now].box],
          }
        : chosenFilter,
    [story, chosenFilter]
  )
  const matched = flows.filter(({ box, app, denies }) =>
    accepts(filter, { ...box, app, denied: denies > 0 })
  )
  const denied = matched.reduce((sum, { denies }) => sum + denies, 0)
  const calls = matched.reduce((sum, { permits }) => sum + permits, denied)

  const map = {
    view,
    boxes,
    flows,
    desired: desiredOf(view),
    filter,
    story,
    preview,
    onFocusBox: (name: string) =>
      !story && setFilter({ ...filter, boxes: toggled(filter.boxes, name) }),
    onFocusApp: (id: string) =>
      !story && setFilter({ ...filter, apps: toggled(filter.apps, id) }),
    onBox: openBox,
    onDestination: openApp,
  }

  const isTelling = !!story && story.phase !== "verdict"
  const viewToggle = (
    <ToggleGroup
      aria-label="View"
      variant="outline"
      spacing={0}
      value={[scene ? "3d" : "map"]}
      onValueChange={([value]) => value && go({ scene: value === "3d" })}
    >
      <ToggleGroupItem value="map">
        <MapIcon aria-hidden /> Map
      </ToggleGroupItem>
      <ToggleGroupItem value="3d">
        <Box aria-hidden /> 3D
      </ToggleGroupItem>
    </ToggleGroup>
  )

  return (
    <Tabs
      value={tab}
      onValueChange={(next) => {
        setRule(undefined)
        go({ tab: next as Tab })
      }}
      className="flex min-h-dvh flex-col gap-0 lg:h-dvh"
    >
      <header className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b px-4 py-3 sm:px-6">
        <h1 className="flex items-center gap-2 text-lg font-semibold wide">
          <img src={at("/logo.svg")} alt="" className="size-7" />
          Strands Fleet
        </h1>
        <TabsList className="max-w-full [scrollbar-width:none] justify-start overflow-x-auto">
          <TabsTrigger value="live">Live</TabsTrigger>
          <TabsTrigger value="blocked">
            Blocked
            {recentlyBlocked > 0 && (
              <span
                className="rounded bg-stop/15 px-1.5 text-xs text-stop tabular-nums"
                title={`${recentlyBlocked} kinds of blocked action in the last ${TREND_MINUTES} minutes`}
              >
                {recentlyBlocked}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="observed">
            Observed
            {currentFindings > 0 && (
              <span className="rounded bg-stop/15 px-1.5 text-xs text-stop tabular-nums">
                {currentFindings}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="paths">Attack paths</TabsTrigger>
          <TabsTrigger value="fleet">Fleet</TabsTrigger>
          <TabsTrigger value="policy">Policy</TabsTrigger>
          <TabsTrigger value="test">
            <FlaskConical aria-hidden /> Test a policy
          </TabsTrigger>
        </TabsList>
        {MANAGE.length > 0 && (
          <nav
            aria-label="Manage"
            className="inline-flex h-8 items-center rounded-lg bg-muted p-[3px]"
          >
            {MANAGE.map(({ name, href }) => (
              <a
                key={href}
                href={href}
                className="inline-flex h-[calc(100%-1px)] items-center rounded-md border border-transparent px-1.5 py-0.5 text-sm font-medium whitespace-nowrap text-muted-foreground hover:text-foreground"
              >
                {name}
              </a>
            ))}
          </nav>
        )}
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

      {boxes.length === 0 && !(tab === "observed" && view.sensors.size > 0) ? (
        <Empty connected={view.connected} />
      ) : (
        <>
          <TabsContent
            value="live"
            className="relative flex min-h-0 flex-1 flex-col overflow-y-auto"
          >
            {story && player ? (
              <StoryBar story={story} player={player} onEnd={end}>
                {viewToggle}
              </StoryBar>
            ) : preview ? (
              <BlockPreview
                key={preview}
                app={preview}
                flows={flows}
                desired={desiredOf(view)}
                onClose={() => setPreview(undefined)}
              />
            ) : (
              <FilterBar
                filter={filter}
                boxes={live}
                onChange={setFilter}
                canShowDeniedOnly
              >
                <p className="text-sm whitespace-nowrap text-muted-foreground tabular-nums max-md:hidden">
                  {filter.deniedOnly
                    ? `${denied.toLocaleString()} denied`
                    : `${calls.toLocaleString()} calls, ${denied.toLocaleString()} denied`}{" "}
                  in {TREND_MINUTES} min
                </p>
                <Button variant="outline" onClick={() => go({ tab: "test" })}>
                  <FlaskConical aria-hidden /> Test a policy
                </Button>
                <AttackMenu boxes={live} onPick={attack} />
                {viewToggle}
              </FilterBar>
            )}
            {scene ? (
              <SceneBoundary>
                <Suspense
                  fallback={
                    <p className="grid flex-1 place-items-center text-muted-foreground">
                      Loading the 3D view
                    </p>
                  }
                >
                  <FleetScene
                    {...map}
                    isCameraFree={isCameraFree}
                    onCameraFree={() => setCameraFree(true)}
                    slots={slots}
                    onSlots={setSlots}
                  />
                </Suspense>
              </SceneBoundary>
            ) : (
              <LiveMap
                {...map}
                slots={slots}
                onSlots={setSlots}
                onDecision={(decision) =>
                  setSelection({ kind: "decision", decision })
                }
                onOutside={() => go({ tab: "observed" })}
              />
            )}
            <div
              className={cn(
                "pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-4 *:pointer-events-auto",
                scene
                  ? isTelling
                    ? "bottom-8"
                    : "xl:justify-end xl:pr-6"
                  : "xl:left-1/2 xl:justify-start xl:pl-10"
              )}
            >
              <AnimatePresence mode="wait">
                {story &&
                  player &&
                  (scene && isTelling ? (
                    <StoryCaption
                      key="caption"
                      story={story}
                      player={player}
                      boxes={boxes}
                      isCameraFree={isCameraFree}
                      onFollow={() => setCameraFree(false)}
                    />
                  ) : (
                    <StoryPanel
                      key="panel"
                      story={story}
                      player={player}
                      boxes={boxes}
                    />
                  ))}
              </AnimatePresence>
            </div>
          </TabsContent>
          <TabsContent value="blocked" className="flex min-h-0 flex-1 flex-col">
            <BlockedView
              view={view}
              boxes={live}
              filter={chosenFilter}
              onFilter={setFilter}
              onDecision={(decision) =>
                setSelection({ kind: "decision", decision })
              }
              onApp={openApp}
              onRule={showRule}
            />
          </TabsContent>
          <TabsContent
            value="observed"
            className="flex min-h-0 flex-1 flex-col"
          >
            <ObservedView
              view={view}
              boxes={boxes}
              onBox={openBox}
              onApp={openApp}
            />
          </TabsContent>
          <TabsContent value="paths" className="flex min-h-0 flex-1 flex-col">
            <AttacksView
              view={view}
              boxes={live}
              agent={agent}
              onAgent={(name) => go({ agent: name })}
              onRule={showRule}
            />
          </TabsContent>
          <TabsContent value="fleet" className="flex min-h-0 flex-1 flex-col">
            <FleetTable view={view} boxes={boxes} onBox={openBox} />
          </TabsContent>
          <TabsContent value="policy" className="flex min-h-0 flex-1 flex-col">
            <PolicyView
              view={view}
              boxes={boxes}
              flows={flows}
              rule={rule}
              onRule={setRule}
              onPreview={previewBlock}
              draft={draft}
              onDraft={setDraft}
              onTest={() => go({ tab: "test" })}
            />
          </TabsContent>
          <TabsContent value="test" className="flex min-h-0 flex-1 flex-col">
            <ReplayView
              view={view}
              boxes={boxes}
              draft={draft}
              scene={scene}
              onScene={(scene) => go({ scene })}
              onUse={(base) => {
                setDraft(base)
                go({ tab: "policy" })
              }}
              onEdit={() => {
                setDraft((known) => known ?? desiredOf(view)?.base)
                go({ tab: "policy" })
              }}
              onBox={openBox}
              onApp={openApp}
            />
          </TabsContent>
        </>
      )}
      <DetailSheet
        view={view}
        boxes={boxes}
        selection={selection}
        onSelect={setSelection}
        onRule={showRule}
        onPreview={previewBlock}
        onAttacks={(name) => {
          setSelection(undefined)
          go({ tab: "paths", agent: name })
        }}
      />
    </Tabs>
  )
}

function Empty({ connected }: { connected: boolean }) {
  return (
    <main className="grid flex-1 place-items-center px-6">
      <div className="max-w-xl space-y-3">
        <img src={at("/logo.svg")} alt="" className="size-14" />
        <h2 className="text-2xl font-semibold wide">
          {connected ? "No box reports yet" : "Connecting to the hub"}
        </h2>
        {connected && (
          <>
            <p className="text-muted-foreground">
              Run <code className="font-mono text-sm">npm run box</code> to
              start a real box on this machine. Or add this table to the
              box.toml file of your own box, then start it.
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
