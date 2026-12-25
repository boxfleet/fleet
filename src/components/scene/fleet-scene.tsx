import { Grid, OrbitControls, RoundedBox } from "@react-three/drei"
import { Canvas, useFrame, useThree } from "@react-three/fiber"
import { Ban, Eye } from "lucide-react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type RefObject,
} from "react"
import {
  AdditiveBlending,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  MathUtils,
  Vector3,
  type Group,
  type Mesh,
  type MeshBasicMaterial,
} from "three"

import { AgentLogo, CoverageMark } from "@/components/fleet/marks"
import { useVisibleDestinations } from "@/lib/destinations"
import { accepts, type Filter } from "@/lib/filter"
import { summaryOf, type Destination, type FleetBox } from "@/lib/fleet-model"
import type { FleetView } from "@/lib/fleet-store"
import type { Flow } from "@/lib/flows"
import {
  ATTACK_PLACES,
  boxesInView,
  newestOf,
  resultOf,
  trailsOf,
  type StepResult,
  type Story,
} from "@/lib/story"
import { cn } from "@/lib/utils"
import type { Decision, Revision } from "@/shared/types"
import { Bloom } from "./bloom"
import {
  Anchored,
  AnchorsContext,
  Card,
  LabelProjector,
  NodeLabel,
} from "./labels"
import {
  alongArc,
  CORE,
  exitPoint,
  MAX_BOXES,
  placeApps,
  placeBoxes,
} from "./layout"
import { Packets } from "./packets"
import { Shield, type ShieldHandle } from "./shield"
import { overShoulderShot, closeUp, wideShot, type Shot } from "./shots"
import { agentTexture, serviceTexture } from "./tile-texture"
import { Trail } from "./trails"

interface Props {
  view: FleetView
  boxes: FleetBox[]
  flows: Flow[]
  desired: Revision | undefined
  filter: Filter
  story: Story | undefined
  isCameraFree: boolean
  onCameraFree: () => void
  slots: string[]
  onSlots: (slots: string[]) => void
  onFocusBox: (name: string) => void
  onFocusApp: (id: string) => void
  onBox: (runId: string) => void
  onDestination: (id: string) => void
}

export default function FleetScene({
  view,
  boxes,
  flows,
  desired,
  filter,
  story,
  isCameraFree,
  onCameraFree,
  slots,
  onSlots,
  onFocusBox,
  onFocusApp,
  onBox,
  onDestination,
}: Props) {
  const still = useReducedMotion() ?? false
  const live = boxes.filter((box) => box.coverage !== "ended")
  const shown = boxesInView(live, filter, story, MAX_BOXES)
  const isFiltered =
    filter.boxes.length > 0 ||
    filter.apps.length > 0 ||
    filter.team !== undefined ||
    filter.deniedOnly
  const matching = flows.filter(({ box, app, denies }) =>
    accepts(filter, { ...box, app, denied: denies > 0 })
  )
  const { visible: apps } = useVisibleDestinations(
    view,
    slots,
    onSlots,
    story
      ? ATTACK_PLACES
      : isFiltered
        ? [...filter.apps, ...matching.map(({ app }) => app)]
        : []
  )

  const boxKey = shown.map(({ run }) => run.runId).join()
  const appKey = apps.map(({ id }) => id).join()
  // The keys hold everything that these layouts read.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const boxPlaces = useMemo(() => placeBoxes(shown), [boxKey])
  const appPlaces = useMemo(
    () => placeApps(appKey ? appKey.split(",") : []),
    [appKey]
  )
  const brightBoxes = new Set(matching.map(({ box }) => box.run.runId))
  const brightApps = new Set(matching.map(({ app }) => app))
  const isBoxFaint = ({ name, run }: FleetBox) =>
    isFiltered && !filter.boxes.includes(name) && !brightBoxes.has(run.runId)
  const trails = trailsOf(story)
  const aim = story?.phase === "attack" ? ATTACK_PLACES[story.step] : undefined
  const isAppFaint = (id: string) =>
    story
      ? id !== aim && !trails.some(({ place }) => place === id)
      : isFiltered && !filter.apps.includes(id) && !brightApps.has(id)
  const shields = useRef(new Map<string, ShieldHandle>())
  const [beams, setBeams] = useState<{ id: number; to: Vector3 }[]>([])
  const nextBeam = useRef(0)
  const beam = useCallback((to: Vector3) => {
    const id = nextBeam.current++
    setBeams((current) => [...current, { id, to }])
    setTimeout(
      () => setBeams((current) => current.filter((one) => one.id !== id)),
      1_400
    )
  }, [])

  const anchors = useRef(new Map<HTMLElement, Vector3>())
  const [denials, setDenials] = useState<Decision[]>([])
  const showDenial = useCallback((decision: Decision) => {
    setDenials((current) => [
      ...current.filter(({ runId }) => runId !== decision.runId),
      decision,
    ])
    setTimeout(
      () => setDenials((current) => current.filter((one) => one !== decision)),
      STOP_MS
    )
  }, [])

  const loaded = live.filter(
    ({ coverage }) => coverage === "enforced" || coverage === "log_only"
  ).length
  const placeOfRun = (boxName: string) => {
    const box = newestOf(shown, boxName)
    return box && boxPlaces.get(box.run.runId)
  }
  const focused =
    filter.boxes.length === 1
      ? shown.find(({ name }) => name === filter.boxes[0])
      : undefined
  const focus = focused && boxPlaces.get(focused.run.runId)
  const attacked = story && placeOfRun(story.scenes[story.now].boxName)
  const record = story?.scenes[story.now].records[story.step]
  const result = record && resultOf(record)
  const cast = (story?.scenes ?? []).flatMap(
    ({ boxName }) => newestOf(shown, boxName)?.run.runId ?? []
  )
  const phase = story?.phase
  const isTelling = phase === "approach" || phase === "attack"
  const isAside = ({ run }: FleetBox) =>
    isTelling
      ? run.boxName !== story?.scenes[story.now].boxName
      : phase === "verdict" && !cast.includes(run.runId)
  const goal = aim ? appPlaces.get(aim) : undefined
  return (
    <div className="relative min-h-[520px] flex-1">
      <Canvas
        flat
        className="!absolute inset-0"
        dpr={[1, 2]}
        camera={{ position: HOME.position, fov: 40 }}
        gl={{ antialias: false }}
        aria-label="The fleet in 3D"
      >
        <color attach="background" args={["#15121b"]} />
        <fog attach="fog" args={["#15121b", 24, 46]} />
        <ambientLight intensity={1.1} />
        <directionalLight position={[6, 12, 8]} intensity={1.7} />
        <pointLight
          position={CORE}
          intensity={60}
          distance={18}
          color="#f3e3bf"
        />
        <Grid
          position={[0, 0, 0]}
          args={[60, 60]}
          cellSize={0.75}
          sectionSize={3}
          cellColor="#2a2434"
          sectionColor="#3d3549"
          cellThickness={0.6}
          sectionThickness={0.9}
          fadeDistance={36}
          fadeStrength={1.6}
          infiniteGrid
        />
        <Core desired={desired} still={still} />
        {beams.map(({ id, to }) => (
          <Beam key={id} to={to} />
        ))}
        <Lanes
          flows={isFiltered ? matching : flows}
          strong={isFiltered && !story}
          boxPlaces={boxPlaces}
          appPlaces={appPlaces}
        />
        {shown.map((box) => {
          const place = boxPlaces.get(box.run.runId)
          if (!place) return null
          return (
            <BoxNode
              key={box.run.runId}
              box={box}
              place={place}
              shields={shields}
              faint={isBoxFaint(box)}
              isAside={isAside(box)}
              onProof={beam}
              onFocus={() => onFocusBox(box.name)}
            />
          )
        })}
        {apps.map((app) => {
          const place = appPlaces.get(app.id)
          if (!place) return null
          return (
            <AppNode
              key={app.id}
              app={app}
              place={place}
              faint={isAppFaint(app.id)}
              onFocus={() => onFocusApp(app.id)}
            />
          )
        })}
        {trails.map(({ key, boxName, place, result }) => {
          const box = placeOfRun(boxName)
          const app = appPlaces.get(place)
          return (
            box &&
            app && <Trail key={key} box={box} app={app} result={result} />
          )
        })}
        <Packets
          boxes={shown}
          filter={filter}
          boxPlaces={boxPlaces}
          appPlaces={appPlaces}
          shields={shields}
          onDeny={showDenial}
          still={still}
        />
        <Camera
          focus={focus}
          attacked={attacked}
          goal={goal}
          result={result}
          phase={phase}
          cast={cast
            .map((runId) => boxPlaces.get(runId))
            .filter((place) => !!place)}
          isCameraFree={!!story && isCameraFree}
          still={still}
          onCameraFree={onCameraFree}
        />
        <LabelProjector anchors={anchors} />
        <Bloom />
      </Canvas>
      <AnchorsContext value={anchors}>
        <div className="pointer-events-none absolute inset-0 isolate overflow-hidden">
          {desired && !isTelling && (
            <Anchored place={CORE_LABEL}>
              <Card className="flex-col gap-0">
                <span className="font-semibold">Policy r{desired.rev}</span>
                <span className="text-muted-foreground tabular-nums">
                  {loaded} of {live.length} boxes loaded it
                </span>
              </Card>
            </Anchored>
          )}
          {shown.map((box) => {
            const place = boxPlaces.get(box.run.runId)
            if (!place) return null
            return (
              <NodeLabel
                key={box.run.runId}
                place={below(place, 1.35, 0.5)}
                name={box.name}
                faint={isBoxFaint(box)}
                isHidden={isTelling || isAside(box)}
                isSelected={filter.boxes.includes(box.name)}
                onFocus={() => onFocusBox(box.name)}
                onDetails={() => onBox(box.run.runId)}
              >
                <AgentLogo agent={box.agent} className="size-3.5" />
                <span className="font-medium">{box.name}</span>
                {box.coverage !== "enforced" && (
                  <CoverageMark
                    coverage={box.coverage}
                    className="text-muted-foreground"
                  />
                )}
              </NodeLabel>
            )
          })}
          {apps.map(({ id, service, blocked }) => {
            const place = appPlaces.get(id)
            if (!place) return null
            return (
              <NodeLabel
                key={id}
                place={below(place, 1.15)}
                name={service.name}
                faint={isAppFaint(id)}
                isHidden={!!story && isAppFaint(id)}
                isSelected={filter.apps.includes(id)}
                onFocus={() => onFocusApp(id)}
                onDetails={() => onDestination(id)}
              >
                {blocked && <Ban aria-hidden className="size-3.5 text-stop" />}
                <span className="font-medium">{service.name}</span>
                {blocked && (
                  <span className="text-muted-foreground">Blocked</span>
                )}
              </NodeLabel>
            )
          })}
          <AnimatePresence>
            {denials.map((decision) => {
              const place = boxPlaces.get(decision.runId)
              if (!place) return null
              return (
                <Anchored key={decision.id} place={below(place, -1.55)}>
                  <motion.p
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    className={cn(
                      "flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium whitespace-nowrap text-background",
                      decision.enforced ? "bg-stop" : "bg-wait"
                    )}
                  >
                    {decision.enforced ? (
                      <Ban aria-hidden className="size-3" />
                    ) : (
                      <Eye aria-hidden className="size-3" />
                    )}
                    {summaryOf(decision)}
                  </motion.p>
                </Anchored>
              )
            })}
          </AnimatePresence>
        </div>
      </AnchorsContext>
      {live.length > shown.length && (
        <p className="absolute bottom-3 left-6 text-xs text-muted-foreground">
          {live.length - shown.length} more boxes in Fleet
        </p>
      )}
    </div>
  )
}

const STOP_MS = 2_600
const CORE_LABEL = CORE.clone().setY(CORE.y + 1.75)

const below = ({ x, y, z }: Vector3, by: number, nearer = 0) =>
  new Vector3(x, y - by, z + nearer)

const pointer = {
  onPointerOver: () => (document.body.style.cursor = "pointer"),
  onPointerOut: () => (document.body.style.cursor = ""),
}

const ASIDE_SCALE = 0.22

function BoxNode({
  box,
  place,
  shields,
  faint,
  isAside,
  onProof,
  onFocus,
}: {
  box: FleetBox
  place: Vector3
  shields: RefObject<Map<string, ShieldHandle>>
  faint: boolean
  isAside: boolean
  onProof: (to: Vector3) => void
  onFocus: () => void
}) {
  const { runId } = box.run
  const register = (handle: ShieldHandle | null) => {
    const all = shields.current
    if (handle) all.set(runId, handle)
    return () => void all.delete(runId)
  }
  useEffect(() => () => void (document.body.style.cursor = ""), [])
  const group = useRef<Group>(null)
  useFrame((_, delta) => {
    const scale = group.current?.scale
    scale?.setScalar(
      MathUtils.damp(scale.x, isAside ? ASIDE_SCALE : 1, 5, delta)
    )
  })
  return (
    <group ref={group} position={place}>
      <RoundedBox
        args={[1.05, 1.05, 1.05]}
        radius={0.12}
        smoothness={4}
        onClick={(event) => {
          event.stopPropagation()
          onFocus()
        }}
        {...pointer}
      >
        <meshStandardMaterial
          map={agentTexture(box.agent)}
          emissiveMap={agentTexture(box.agent)}
          emissive="#ffffff"
          emissiveIntensity={faint ? 0.02 : 0.38}
          color={faint ? "#4a4354" : "#ffffff"}
          roughness={0.45}
          metalness={0.15}
        />
      </RoundedBox>
      <Shield
        ref={register}
        coverage={box.coverage}
        faint={faint}
        onClosed={() => onProof(place)}
      />
    </group>
  )
}

function AppNode({
  app,
  place,
  faint,
  onFocus,
}: {
  app: Destination & { id: string }
  place: Vector3
  faint: boolean
  onFocus: () => void
}) {
  const group = useRef<Group>(null)
  useEffect(() => {
    group.current?.lookAt(0, 3.5, 12)
  }, [place])
  const isDim = faint || app.blocked
  return (
    <group ref={group} position={place}>
      <RoundedBox
        args={[1.5, 1.5, 0.22]}
        radius={0.1}
        smoothness={4}
        onClick={(event) => {
          event.stopPropagation()
          onFocus()
        }}
        {...pointer}
      >
        <meshStandardMaterial color={isDim ? "#1d1925" : "#241f2d"} />
      </RoundedBox>
      <mesh position={[0, 0, 0.116]} raycast={() => null}>
        <planeGeometry args={[1.3, 1.3]} />
        <meshBasicMaterial
          map={serviceTexture(app.service)}
          color={isDim ? "#4a4354" : "#ffffff"}
        />
      </mesh>
    </group>
  )
}

const LANE_STEPS = 18

/** All the paths in one geometry, rebuilt only when a path appears, ends or changes its look. */
function Lanes({
  flows,
  strong,
  boxPlaces,
  appPlaces,
}: {
  flows: Flow[]
  strong: boolean
  boxPlaces: Map<string, Vector3>
  appPlaces: Map<string, Vector3>
}) {
  const key = flows
    .filter(({ permits }) => permits > 0)
    .map(({ box, app }) => `${box.run.runId} ${app}`)
    .sort()
    .join()
  const geometry = useMemo(() => {
    const points: number[] = []
    const [from, a, b] = [new Vector3(), new Vector3(), new Vector3()]
    for (const lane of key.split(",")) {
      const [runId, app] = lane.split(" ")
      const box = boxPlaces.get(runId)
      const to = appPlaces.get(app)
      if (!box || !to) continue
      exitPoint(box, to, from)
      for (let step = 0; step < LANE_STEPS; step++) {
        alongArc(from, to, step / LANE_STEPS, a)
        alongArc(from, to, (step + 1) / LANE_STEPS, b)
        points.push(a.x, a.y, a.z, b.x, b.y, b.z)
      }
    }
    return new BufferGeometry().setAttribute(
      "position",
      new Float32BufferAttribute(points, 3)
    )
  }, [key, boxPlaces, appPlaces])
  useEffect(() => () => geometry.dispose(), [geometry])
  return (
    <lineSegments
      geometry={geometry}
      frustumCulled={false}
      raycast={() => null}
    >
      <lineBasicMaterial
        color="#aca3b5"
        transparent
        opacity={strong ? 0.45 : 0.13}
        depthWrite={false}
      />
    </lineSegments>
  )
}

const WAVE_S = 1.9

/** The policy itself. A new revision sends a wave over the floor. */
function Core({
  desired,
  still,
}: {
  desired: Revision | undefined
  still: boolean
}) {
  const crystal = useRef<Group>(null)
  const wave = useRef<Mesh>(null)
  const age = useRef(WAVE_S)
  const known = useRef(desired?.rev)

  useFrame(({ clock }, delta) => {
    if (known.current !== desired?.rev) {
      if (known.current !== undefined) age.current = 0
      known.current = desired?.rev
    }
    if (crystal.current && !still) {
      crystal.current.rotation.y += delta * (age.current < WAVE_S ? 5 : 0.35)
      crystal.current.position.y =
        CORE.y + Math.sin(clock.elapsedTime * 0.9) * 0.14
    }
    if (!wave.current) return
    wave.current.visible = age.current < WAVE_S
    if (age.current >= WAVE_S) return
    age.current += delta
    const t = Math.min(1, age.current / WAVE_S)
    const material = wave.current.material as MeshBasicMaterial
    wave.current.scale.setScalar(0.5 + 19 * (1 - (1 - t) ** 2))
    material.opacity = (1 - t) * 0.9
  })

  return (
    <>
      <group ref={crystal} position={CORE}>
        <mesh>
          <octahedronGeometry args={[0.78, 0]} />
          <meshStandardMaterial
            color="#f3e3bf"
            emissive="#f3e3bf"
            emissiveIntensity={0.55}
            roughness={0.2}
            metalness={0.3}
            flatShading
          />
        </mesh>
        <mesh>
          <octahedronGeometry args={[1.12, 0]} />
          <meshBasicMaterial
            color="#f3e3bf"
            wireframe
            transparent
            opacity={0.35}
          />
        </mesh>
      </group>
      <mesh
        ref={wave}
        position={[CORE.x, 0.03, CORE.z + 5]}
        rotation={[-Math.PI / 2, 0, 0]}
        visible={false}
        raycast={() => null}
      >
        <ringGeometry args={[0.9, 1, 96]} />
        <meshBasicMaterial
          color={new Color("#fbb315").multiplyScalar(1.6)}
          toneMapped={false}
          transparent
          blending={AdditiveBlending}
          depthWrite={false}
        />
      </mesh>
    </>
  )
}

const UP = new Vector3(0, 1, 0)

/** Joins the policy and a box for a moment when that box proves that it loaded the policy. */
function Beam({ to }: { to: Vector3 }) {
  const mesh = useRef<Mesh>(null)
  const middle = CORE.clone().lerp(to, 0.5)
  const span = to.clone().sub(CORE)
  useEffect(() => {
    mesh.current?.quaternion.setFromUnitVectors(
      UP,
      to.clone().sub(CORE).normalize()
    )
  }, [to])
  useFrame((_, delta) => {
    if (!mesh.current) return
    const material = mesh.current.material as MeshBasicMaterial
    material.opacity *= Math.exp(-delta * 2.6)
  })
  return (
    <mesh ref={mesh} position={middle} raycast={() => null}>
      <cylinderGeometry args={[0.035, 0.035, span.length(), 8, 1, true]} />
      <meshBasicMaterial
        color={new Color("#5ecf9f").multiplyScalar(2)}
        toneMapped={false}
        transparent
        blending={AdditiveBlending}
        depthWrite={false}
      />
    </mesh>
  )
}

const BROWSE_PACE = 2.8
const STORY_PACE = 1.6

const HOME: Shot = {
  target: new Vector3(0, 3.3, -2.2),
  position: new Vector3(0, 10, 19.5),
}

const boxShot = ({ x, y, z }: Vector3): Shot => ({
  target: new Vector3(x * 0.8, y + 1.3, z - 1.4),
  position: new Vector3(x * 1.05 + 0.8, y + 3.4, z + 9),
})

/** Flies to each new shot, and sways a little until somebody takes the controls. */
function Camera({
  focus,
  attacked,
  goal: app,
  result,
  phase,
  cast,
  isCameraFree,
  still,
  onCameraFree,
}: {
  focus: Vector3 | undefined
  attacked: Vector3 | undefined
  goal: Vector3 | undefined
  result: StepResult | undefined
  phase: Story["phase"] | undefined
  cast: Vector3[]
  isCameraFree: boolean
  still: boolean
  onCameraFree: () => void
}) {
  const [first, second] = cast
  const shot = useMemo(() => {
    if (!attacked) return focus ? boxShot(focus) : HOME
    if (phase === "approach") return closeUp(attacked)
    if (phase === "attack") return overShoulderShot(attacked, app, result)
    return wideShot([first, second].filter((place) => !!place))
  }, [attacked, phase, app, result, focus, first, second])

  const pace = phase ? STORY_PACE : BROWSE_PACE
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null)
  const { camera } = useThree()
  const isFlying = useRef(false)
  const isHeld = useRef(false)
  const swayFrom = useRef<number>(undefined)
  const [goal] = useState(() => ({
    target: HOME.target.clone(),
    position: HOME.position.clone(),
  }))

  useEffect(() => {
    if (isCameraFree) return
    goal.target.copy(shot.target)
    goal.position.copy(shot.position)
    isFlying.current = true
    isHeld.current = false
    swayFrom.current = undefined
  }, [shot, isCameraFree, goal])

  useFrame(({ clock }, delta) => {
    const orbit = controls.current
    if (!orbit) return
    if (isFlying.current) {
      const share = still ? 1 : 1 - Math.exp(-delta * pace)
      camera.position.lerp(goal.position, share)
      orbit.target.lerp(goal.target, share)
      if (
        camera.position.distanceTo(goal.position) < 0.04 &&
        orbit.target.distanceTo(goal.target) < 0.04
      )
        isFlying.current = false
    } else if (!still && !isHeld.current) {
      swayFrom.current ??= clock.elapsedTime
      const angle =
        Math.sin((clock.elapsedTime - swayFrom.current) * 0.16) * 0.2
      const reach = goal.position.clone().sub(goal.target)
      camera.position.copy(reach.applyAxisAngle(UP, angle).add(goal.target))
    }
    orbit.update()
  })

  return (
    <OrbitControls
      ref={controls}
      enablePan={false}
      minDistance={3}
      maxDistance={28}
      maxPolarAngle={1.48}
      onStart={() => {
        isFlying.current = false
        isHeld.current = true
        onCameraFree()
      }}
    />
  )
}
