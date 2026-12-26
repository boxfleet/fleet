import type { Decision } from "@/shared/types"

interface Point {
  x: number
  y: number
}

export interface Layout {
  width: number
  height: number
  gateX: number
  boxes: Map<string, Point>
  destinations: Map<string, Point>
}

type Fate = "pass" | "stop" | "leak"

export interface Lane {
  from: string
  to: string
  /** 0 to 1, against the busiest lane. */
  volume: number
  /** Nothing gets past the policy, so the lane ends at the gate. */
  closed: boolean
  /** "ghost" shows what a planned block would stop. */
  look: "normal" | "focus" | "faint" | "ghost"
}

export interface MapTrail {
  from: string
  to: string
  isStopped: boolean
}

/** A tool that does not go through Box, so its line goes around the gate. */
export interface Detour {
  from: string
  to: string
}

interface Flight {
  decision: Decision
  to: string
  fate: Fate
  startAt: number
  faint: boolean
}

const COLORS: Record<Fate, string> = {
  pass: "#f3e3bf",
  stop: "#ff6f5b",
  leak: "#fbb315",
}
const LEG_MS = 750
const BURST_MS = 900
const TRAIL = 0.16
const MAX_FLIGHTS = 220
const HIT_RADIUS = 20
/** The pieces of a stopped call, which fly back towards its box. */
const SHARDS = 9
const FAINT = 0.1
/** Above the gate and its label. */
const DETOUR_Y = 6
const LANE_ALPHA: Record<Lane["look"], number> = {
  normal: 0.22,
  focus: 0.6,
  faint: 0.05,
  ghost: 0.9,
}

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2)

/** One leg is a curve that leaves and arrives level. */
function along(from: Point, to: Point, t: number): Point {
  const bend = (to.x - from.x) * 0.5
  const u = 1 - t
  const [a, b, c, d] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
  return {
    x: a * from.x + b * (from.x + bend) + c * (to.x - bend) + d * to.x,
    y: (a + b) * from.y + (c + d) * to.y,
  }
}

function curve(context: CanvasRenderingContext2D, from: Point, to: Point) {
  const bend = (to.x - from.x) * 0.5
  context.moveTo(from.x, from.y)
  context.bezierCurveTo(from.x + bend, from.y, to.x - bend, to.y, to.x, to.y)
}

/** Draws each decision as a dot that leaves its box and meets the policy at the gate. */
export class TrafficRenderer {
  private flights: Flight[] = []
  private lanes: Lane[] = []
  private trails: MapTrail[] = []
  private detours: Detour[] = []
  private layout: Layout | undefined
  private frame = 0
  private readonly context: CanvasRenderingContext2D
  private readonly canvas: HTMLCanvasElement
  private readonly still: boolean

  constructor(canvas: HTMLCanvasElement, still: boolean) {
    this.canvas = canvas
    this.context = canvas.getContext("2d")!
    this.still = still
  }

  start() {
    const loop = (now: number) => {
      this.draw(now)
      this.frame = requestAnimationFrame(loop)
    }
    this.frame = requestAnimationFrame(loop)
  }

  stop() {
    cancelAnimationFrame(this.frame)
  }

  resize(layout: Layout) {
    this.layout = layout
    const scale = window.devicePixelRatio || 1
    const width = Math.round(layout.width * scale)
    const height = Math.round(layout.height * scale)
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width
      this.canvas.height = height
    }
    this.context.setTransform(scale, 0, 0, scale, 0, 0)
  }

  setLanes(lanes: Lane[]) {
    this.lanes = lanes
  }

  setTrails(trails: MapTrail[]) {
    this.trails = trails
  }

  setDetours(detours: Detour[]) {
    this.detours = detours
  }

  launch(
    decision: Decision,
    to: string,
    look: { faint: boolean; ghost: boolean }
  ) {
    const fate: Fate =
      decision.verdict === "permit" && !look.ghost
        ? "pass"
        : decision.enforced || look.ghost
          ? "stop"
          : "leak"
    const now = performance.now()
    // The hub sends decisions in groups, so spread them out.
    this.flights.push({
      decision,
      to,
      fate,
      startAt: now + Math.random() * 350,
      faint: look.faint,
    })
    if (this.flights.length > MAX_FLIGHTS) this.flights.shift()
  }

  /** The decision whose dot is nearest to a point, if one is close enough to mean it. */
  at(point: Point): Decision | undefined {
    const now = performance.now()
    let best: { decision: Decision; distance: number } | undefined
    for (const flight of this.flights) {
      if (flight.faint) continue
      const place = this.placeOf(flight, now)
      if (!place) continue
      const distance = Math.hypot(place.x - point.x, place.y - point.y)
      if (distance < HIT_RADIUS && distance < (best?.distance ?? Infinity)) {
        best = { decision: flight.decision, distance }
      }
    }
    return best?.decision
  }

  private ends(from: string, to: string) {
    const start = this.layout?.boxes.get(from)
    const end = this.layout?.destinations.get(to)
    if (!this.layout || !start || !end) return undefined
    return {
      start,
      end,
      gate: { x: this.layout.gateX, y: start.y * 0.45 + end.y * 0.55 },
    }
  }

  private placeOf(flight: Flight, now: number): Point | undefined {
    const ends = this.ends(flight.decision.runId, flight.to)
    const age = now - flight.startAt
    if (!ends || age < 0) return undefined
    if (this.still) return ends.gate
    if (age < LEG_MS) return along(ends.start, ends.gate, ease(age / LEG_MS))
    if (flight.fate === "stop") return ends.gate
    return along(
      ends.gate,
      ends.end,
      ease(Math.min(1, (age - LEG_MS) / LEG_MS))
    )
  }

  private draw(now: number) {
    const { context, layout } = this
    if (!layout) return
    context.clearRect(0, 0, layout.width, layout.height)
    this.drawLanes()
    this.drawTrails()
    this.drawDetours()
    this.flights = this.flights.filter((flight) => {
      const life = flight.fate === "stop" ? LEG_MS + BURST_MS : LEG_MS * 2 + 250
      return now - flight.startAt < life
    })
    for (const flight of this.flights) this.drawFlight(flight, now)
    context.globalAlpha = 1
  }

  private drawLanes() {
    const { context } = this
    for (const { from, to, volume, closed, look } of this.lanes) {
      const ends = this.ends(from, to)
      if (!ends) continue
      const isStopped = closed || look === "ghost"
      context.lineWidth = 1 + 4 * volume ** 1.5
      context.strokeStyle = isStopped ? COLORS.stop : "#aca3b5"
      context.globalAlpha =
        LANE_ALPHA[look] * (look === "normal" ? 0.4 + 0.6 * volume : 1)
      context.beginPath()
      curve(context, ends.start, ends.gate)
      if (!isStopped) curve(context, ends.gate, ends.end)
      context.stroke()
      if (look === "ghost" || (closed && look === "focus"))
        this.drawPlanned(ends)
    }
  }

  private drawPlanned({ gate, end }: { gate: Point; end: Point }) {
    const { context } = this
    context.lineWidth = 1
    context.globalAlpha = 0.45
    context.setLineDash([3, 6])
    context.beginPath()
    curve(context, gate, end)
    context.stroke()
    context.setLineDash([])
  }

  private drawTrails() {
    const { context } = this
    for (const { from, to, isStopped } of this.trails) {
      const ends = this.ends(from, to)
      if (!ends) continue
      context.strokeStyle = isStopped ? COLORS.stop : COLORS.leak
      context.lineWidth = 2.5
      context.globalAlpha = 0.95
      context.beginPath()
      curve(context, ends.start, ends.gate)
      if (!isStopped) curve(context, ends.gate, ends.end)
      context.stroke()
      if (!isStopped) continue
      this.drawPlanned(ends)
      context.globalAlpha = 1
      context.lineWidth = 2.5
      this.drawCross(ends.gate)
    }
  }

  private drawDetours() {
    const { context, layout } = this
    if (!layout) return
    for (const { from, to } of this.detours) {
      const ends = this.ends(from, to)
      if (!ends) continue
      const above = { x: layout.gateX, y: DETOUR_Y }
      context.strokeStyle = COLORS.stop
      context.lineWidth = 2
      context.globalAlpha = 0.9
      context.setLineDash([6, 5])
      context.beginPath()
      curve(context, ends.start, above)
      curve(context, above, ends.end)
      context.stroke()
      context.setLineDash([])
    }
  }

  private drawCross({ x, y }: Point) {
    const { context } = this
    context.beginPath()
    context.moveTo(x - 5, y - 5)
    context.lineTo(x + 5, y + 5)
    context.moveTo(x + 5, y - 5)
    context.lineTo(x - 5, y + 5)
    context.stroke()
  }

  private drawFlight(flight: Flight, now: number) {
    const ends = this.ends(flight.decision.runId, flight.to)
    const place = this.placeOf(flight, now)
    if (!ends || !place) return
    const { context } = this
    const age = now - flight.startAt
    const color =
      flight.fate === "stop" && age < LEG_MS ? COLORS.pass : COLORS[flight.fate]
    context.fillStyle = color
    context.strokeStyle = color
    if (flight.faint) {
      context.globalAlpha = FAINT
      context.beginPath()
      context.arc(place.x, place.y, 3, 0, Math.PI * 2)
      context.fill()
      return
    }

    if (flight.fate === "stop" && age >= LEG_MS) {
      this.drawStop(ends.gate, (age - LEG_MS) / BURST_MS)
      return
    }
    if (!this.still) this.drawTrail(ends, age)
    context.globalAlpha = Math.max(0, 1 - Math.max(0, age - LEG_MS * 2) / 250)
    context.beginPath()
    context.arc(place.x, place.y, 4, 0, Math.PI * 2)
    context.fill()
    // A ripple in the gate shows where the policy looked.
    const crossing = 1 - Math.abs(age - LEG_MS) / 260
    if (crossing > 0) {
      context.globalAlpha = crossing * 0.8
      context.lineWidth = 2
      context.beginPath()
      context.moveTo(ends.gate.x, ends.gate.y - 22 * crossing)
      context.lineTo(ends.gate.x, ends.gate.y + 22 * crossing)
      context.stroke()
    }
  }

  private drawTrail(
    ends: { start: Point; gate: Point; end: Point },
    age: number
  ) {
    const { context } = this
    const second = age >= LEG_MS
    const [from, to] = second ? [ends.gate, ends.end] : [ends.start, ends.gate]
    const head = Math.min(1, (second ? age - LEG_MS : age) / LEG_MS)
    context.lineWidth = 2
    context.lineCap = "round"
    const steps = 7
    for (let step = 0; step < steps; step++) {
      const t0 = Math.max(0, head - (TRAIL * (step + 1)) / steps)
      const t1 = Math.max(0, head - (TRAIL * step) / steps)
      if (t0 === t1) break
      const a = along(from, to, ease(t0))
      const b = along(from, to, ease(t1))
      context.globalAlpha = 0.55 * (1 - step / steps)
      context.beginPath()
      context.moveTo(a.x, a.y)
      context.lineTo(b.x, b.y)
      context.stroke()
    }
  }

  private drawStop(at: Point, t: number) {
    const { context } = this
    const out = 1 - (1 - t) ** 3
    const reach = 30 + 60 * out
    const glow = context.createLinearGradient(0, at.y - reach, 0, at.y + reach)
    glow.addColorStop(0, "transparent")
    glow.addColorStop(0.5, COLORS.stop)
    glow.addColorStop(1, "transparent")
    context.save()
    context.globalAlpha = (1 - t) ** 2
    context.fillStyle = glow
    context.fillRect(at.x - 1.5, at.y - reach, 3, reach * 2)
    context.restore()
    context.lineWidth = 1.5
    context.globalAlpha = (1 - t) ** 2
    context.beginPath()
    for (let shard = 0; shard < SHARDS; shard++) {
      const angle = Math.PI * (0.6 + (0.8 * shard) / (SHARDS - 1))
      const distance = (14 + 13 * ((shard * 7) % 5)) * out
      const [x, y] = [Math.cos(angle), Math.sin(angle)]
      context.moveTo(at.x + x * distance, at.y + y * distance)
      context.lineTo(at.x + x * (distance + 6), at.y + y * (distance + 6))
    }
    context.stroke()
    context.lineWidth = 2
    context.globalAlpha = (1 - t) * 0.7
    context.beginPath()
    context.arc(at.x, at.y, 6 + 24 * out, 0, Math.PI * 2)
    context.stroke()
    // The cross says "denied" without the colour.
    context.globalAlpha = 1 - t ** 3
    context.lineWidth = 2.5
    this.drawCross(at)
  }
}
