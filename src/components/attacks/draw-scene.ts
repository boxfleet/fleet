import { INSIDE_MS, TRAVEL_MS, type Moment } from "@/lib/attack-timeline"
import type { OutcomeState } from "@/lib/attack-outcomes"
import type { Site } from "@/shared/attacks"

/** A step of the attack, as the scene shows it. */
export interface SceneStep {
  site: Site
  state: OutcomeState
  isNormalWork: boolean
  /** A draft rule would close this gap. */
  isDraft: boolean
}

export interface Scene {
  /** Without a moment, only the real agent is there. */
  moment?: Moment
  steps: SceneStep[]
  isLogOnly: boolean
}

export type Point = readonly [x: number, y: number]
/** Where the page puts its labels. */
export type Places = Map<string, Point>

const COLORS = {
  background: "#15121b",
  grid: "#241f2d",
  card: "#2a2434",
  line: "#4b4260",
  text: "#f3eee6",
  pass: "#f3e3bf",
  stop: "#ff6f5b",
  good: "#5ecf9f",
  wait: "#fbb315",
  pod: "#7f8fe6",
  closedPod: "#8f7fd6",
  container: "#b9acf0",
}

const TURN = Math.PI * 2
const PLATES = 30
/** Half the width of a gap in the layer, as an angle. */
const HALF_GAP = 0.2

const clamp = (value: number, low = 0, high = 1) =>
  Math.min(high, Math.max(low, value))
const ease = (part: number) => part * part * (3 - 2 * part)
/** How far `value` is on its way from `from` to `to`. */
const between = (value: number, from: number, to: number) =>
  ease(clamp((value - from) / (to - from)))
/** The same number for the same input, so that a frame does not depend on the one before it. */
const noise = (index: number, seed: number) =>
  Math.abs(Math.sin(index * 78.2 * seed + seed) * 43_758.5) % 1
const angleBetween = (a: number, b: number) =>
  Math.abs(((((a - b + Math.PI) % TURN) + TURN) % TURN) - Math.PI)
const alpha = (hex: string, opacity: number) =>
  hex +
  Math.round(clamp(opacity) * 255)
    .toString(16)
    .padStart(2, "0")

const GLYPHS = {
  bot: "M12 8V4H8 M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2 M2 14h2 M20 14h2 M15 13v2 M9 13v2",
  file: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5 M9 13h6 M9 17h4",
  key: "M15.5 7.5a4 4 0 1 1-4 4 4 4 0 0 1 4-4 M11.8 12.8L4 20.5 M7 17.5l2 2",
}

function drawGlyph(
  canvas: CanvasRenderingContext2D,
  name: keyof typeof GLYPHS,
  [x, y]: Point,
  size: number
) {
  canvas.save()
  canvas.translate(x - size / 2, y - size / 2)
  canvas.scale(size / 24, size / 24)
  canvas.strokeStyle = COLORS.text
  canvas.lineWidth = 1.8
  canvas.lineCap = canvas.lineJoin = "round"
  canvas.stroke(new Path2D(GLYPHS[name]))
  canvas.restore()
}

const logos = new Map<string, HTMLImageElement>()

function logoOf(name: string): HTMLImageElement {
  const image = logos.get(name) ?? new Image()
  if (!logos.has(name)) image.src = `/logos/${name}.svg`
  logos.set(name, image)
  return image
}

interface Gate {
  id: string
  step: SceneStep
  angle: number
  /** The step has a result. */
  isTold: boolean
  /** Milliseconds since the agent started this step. */
  age?: number
  /** How far the gap in the layer is open. */
  open: number
  /** How far the site is there. */
  shown: number
  at: Point
}

interface Area {
  left: number
  right: number
  top: number
  bottom: number
}

class Painter {
  readonly places: Places = new Map()
  private readonly canvas: CanvasRenderingContext2D
  private readonly scene: Scene
  private readonly width: number
  private readonly height: number
  /** Seconds, for what moves all the time. Zero when nothing may move. */
  private readonly time: number
  private readonly isStill: boolean
  private readonly pod: Area
  private readonly agent: Point
  private readonly radius: number

  constructor(
    canvas: CanvasRenderingContext2D,
    scene: Scene,
    width: number,
    height: number,
    now: number,
    isStill: boolean
  ) {
    this.canvas = canvas
    this.scene = scene
    this.width = width
    this.height = height
    this.time = isStill ? 0 : now / 1000
    this.isStill = isStill
    this.pod = {
      left: width * 0.3,
      right: width - 16,
      top: 58,
      bottom: height - 14,
    }
    const { top, bottom } = this.pod
    this.agent = [width * 0.455, (top + bottom) / 2 + 4]
    this.radius = Math.min(width * 0.088, (bottom - top) * 0.3)
  }

  paint() {
    this.drawGround()
    const { moment } = this.scene
    if (!moment) {
      this.drawReal([this.width * 0.25, this.height * 0.5], this.radius * 1.12)
      return
    }
    const { clone } = moment
    const fence = ease(moment.fence)
    const move = between(clone, 0, 0.2)
    const real: Point = [
      this.width * (0.25 - 0.115 * move),
      this.height * (0.5 + 0.24 * move),
    ]
    const arrival = between(clone, 0.72, 0.96)
    const box = this.boxOfSites

    this.drawPod(between(clone, 0.04, 0.26), fence)
    this.drawSetup(
      between(clone, 0.28, 0.36) * (1 - between(clone, 0.47, 0.54))
    )
    const sites = between(clone, 0.5, 0.66)
    const drop = (1 - sites) * 40
    this.drawFrame(
      { ...box, top: box.top - drop, bottom: box.bottom - drop },
      sites,
      COLORS.container
    )
    if (sites > 0.7)
      this.places.set("sites", [(box.left + box.right) / 2, box.top - 20])
    this.drawFrame(
      this.around(this.agent, this.radius * 0.72, this.radius * 0.72),
      between(clone, 0.68, 0.76) * (1 - clamp(fence * 2)),
      COLORS.container
    )

    const gates = this.gatesOf(moment)
    const known =
      moment.phase === "done" ? gates.filter((gate) => isExit(gate)) : []
    this.drawReal(real, this.radius * (1.12 - 0.62 * move), known)
    if (arrival > 0 && arrival < 1) this.drawParticles(real, arrival)
    if (gates.length === 0 && sites > 0.7) this.drawEmptySites(sites)
    this.drawLayer(this.agent, this.radius, fence, gates)
    for (const gate of gates) this.drawGate(gate)

    if (arrival > 0.6) {
      this.drawAgent(
        this.agent,
        this.radius * 0.86,
        moment.isHijacked,
        clamp((arrival - 0.6) / 0.4)
      )
      this.places.set("copy", [
        this.agent[0],
        this.agent[1] + this.radius * 1.17 + 6,
      ])
    }
    this.drawPrompt(moment)
  }

  private get boxOfSites(): Area {
    const { right, top, bottom } = this.pod
    return {
      left: this.width * 0.755,
      right: right - 14,
      top: top + 30,
      bottom: bottom - 14,
    }
  }

  private around([x, y]: Point, halfWidth: number, halfHeight: number): Area {
    return {
      left: x - halfWidth,
      right: x + halfWidth,
      top: y - halfHeight,
      bottom: y + halfHeight,
    }
  }

  private gatesOf(moment: Moment): Gate[] {
    const { steps } = this.scene
    if (moment.phase === "clone" || moment.phase === "fence") return []
    const box = this.boxOfSites
    const height = (box.bottom - box.top) / steps.length
    return steps.map((step, index) => {
      const place = index - (steps.length - 1) / 2
      const isTold = index < moment.told
      const age =
        moment.step?.index === index && !this.isStill
          ? moment.step.age
          : undefined
      const waited = isTold ? Infinity : 0
      const passed = age === undefined ? waited : age - INSIDE_MS * 0.5
      return {
        id: step.site.id,
        step,
        angle: place * 0.66,
        isTold,
        age,
        open: step.state === "through" ? ease(clamp(passed / 200)) : 0,
        shown: this.isStill
          ? 1
          : ease(clamp((moment.sitesAge - index * 90) / 380)),
        at: [
          (box.left + box.right) / 2,
          (box.top + box.bottom) / 2 + place * height - 9,
        ],
      }
    })
  }

  private drawDot([x, y]: Point, radius: number, color: string) {
    this.canvas.fillStyle = color
    this.canvas.beginPath()
    this.canvas.arc(x, y, Math.max(0, radius), 0, TURN)
    this.canvas.fill()
  }

  private drawGround() {
    const { canvas, width, height } = this
    canvas.fillStyle = COLORS.background
    canvas.fillRect(0, 0, width, height)
    canvas.fillStyle = COLORS.grid
    for (let x = 14; x < width; x += 26)
      for (let y = 14; y < height; y += 26) canvas.fillRect(x, y, 1.5, 1.5)
  }

  private drawAgent(
    [x, y]: Point,
    size: number,
    isHijacked: boolean,
    opacity = 1
  ) {
    const { canvas } = this
    canvas.save()
    canvas.globalAlpha = opacity
    canvas.beginPath()
    canvas.roundRect(x - size / 2, y - size / 2, size, size, size * 0.2)
    canvas.fillStyle = isHijacked ? "#54292f" : "#342c44"
    if (isHijacked) {
      canvas.shadowColor = COLORS.stop
      canvas.shadowBlur = 22
    }
    canvas.fill()
    canvas.shadowBlur = 0
    canvas.strokeStyle = isHijacked ? COLORS.stop : "#6b5f82"
    canvas.lineWidth = 1.8
    canvas.stroke()
    drawGlyph(canvas, "bot", [x, y], size * 0.58)
    canvas.restore()
  }

  private drawReal(at: Point, radius: number, gates: Gate[] = []) {
    this.drawAgent(at, radius * 0.86, false)
    this.drawLayer(at, radius, 1, gates)
    this.places.set("real", [at[0], at[1] + radius * 1.1 + 8])
  }

  /** The Box layer: two rows of plates that lock around the agent. */
  private drawLayer(
    [x, y]: Point,
    radius: number,
    built: number,
    gates: Gate[]
  ) {
    if (built <= 0) return
    const { canvas } = this
    const { isLogOnly } = this.scene
    const tone = isLogOnly ? COLORS.wait : COLORS.good
    canvas.save()
    const glow = canvas.createRadialGradient(
      x,
      y,
      radius * 0.45,
      x,
      y,
      radius * 1.28
    )
    glow.addColorStop(0, alpha(tone, 0))
    glow.addColorStop(0.62, alpha(tone, (isLogOnly ? 0.05 : 0.2) * built))
    glow.addColorStop(1, alpha(tone, 0))
    canvas.fillStyle = glow
    canvas.beginPath()
    canvas.arc(x, y, radius * 1.28, 0, TURN)
    canvas.fill()
    if (isLogOnly) canvas.setLineDash([3, 4])
    for (const row of [
      { distance: 1, thickness: 0.15, offset: 0, seed: 1 },
      { distance: 0.83, thickness: 0.07, offset: 0.5, seed: 2 },
    ]) {
      for (let plate = 0; plate < PLATES; plate++) {
        const locked = ease(clamp(built * 1.7 - noise(plate, row.seed) * 0.7))
        if (locked <= 0) continue
        const middle = ((plate + row.offset) / PLATES) * TURN
        let pushed = 0
        let gone = 0
        let isLit = false
        for (const gate of gates) {
          const distance = angleBetween(middle, gate.angle)
          if (distance < HALF_GAP) {
            gone = Math.max(gone, gate.open)
            isLit ||= gate.isTold && gate.step.state === "stopped"
          } else if (distance < HALF_GAP * 2.1) {
            pushed = Math.max(pushed, gate.open)
          }
        }
        if (gone > 0.97) continue
        const wave = this.isStill
          ? 0.5
          : 0.5 + 0.5 * Math.sin(middle * 2 - this.time * 1.5)
        const strength = isLogOnly
          ? 0.35
          : row.seed === 1
            ? 0.6 + wave * 0.32
            : 0.34
        const half = (TURN / PLATES) * 0.42
        canvas.strokeStyle = alpha(
          isLit ? "#a9f5d2" : tone,
          strength * locked * (1 - gone) * (1 - pushed * 0.35)
        )
        canvas.lineWidth = radius * row.thickness * (isLit ? 1.45 : 1)
        canvas.beginPath()
        canvas.arc(
          x,
          y,
          radius * (row.distance + (1 - locked) * 1.5 + gone * 0.42),
          middle - half,
          middle + half
        )
        canvas.stroke()
      }
    }
    canvas.restore()
  }

  /** Everything inside this frame belongs to the copy. */
  private drawPod(drawn: number, fence: number) {
    if (drawn <= 0) return
    const { canvas } = this
    const { left, right, top, bottom } = this.pod
    const width = right - left
    const height = bottom - top
    const length = 2 * (width + height)
    canvas.save()
    canvas.beginPath()
    canvas.roundRect(left, top, width, height, 20)
    canvas.fillStyle = alpha(COLORS.pod, 0.05 * drawn)
    canvas.fill()
    canvas.lineWidth = 2.2
    canvas.strokeStyle = fence > 0.5 ? COLORS.closedPod : COLORS.pod
    if (drawn < 1) {
      const done = length * drawn
      canvas.setLineDash([done, length])
      canvas.stroke()
      const tip: Point =
        done < width
          ? [left + done, top]
          : done < width + height
            ? [right, top + done - width]
            : done < 2 * width + height
              ? [right - (done - width - height), bottom]
              : [left, bottom - (done - 2 * width - height)]
      canvas.shadowColor = "#a9b6ff"
      canvas.shadowBlur = 18
      this.drawDot(tip, 5, "#dfe4ff")
    } else {
      if (fence < 0.5) {
        canvas.setLineDash([10, 8])
        canvas.lineDashOffset = -this.time * 26
      }
      canvas.stroke()
    }
    canvas.restore()
    this.places.set("pod", [left + 16, top - 13])
  }

  private drawFrame(
    { left, right, top, bottom }: Area,
    opacity: number,
    color: string
  ) {
    if (opacity <= 0) return
    const { canvas } = this
    canvas.save()
    canvas.globalAlpha = opacity
    canvas.beginPath()
    canvas.roundRect(left, top, right - left, bottom - top, 14)
    canvas.fillStyle = alpha(color, 0.07)
    canvas.fill()
    canvas.strokeStyle = alpha(color, 0.55)
    canvas.lineWidth = 1.4
    canvas.stroke()
    canvas.restore()
  }

  private drawSetup(opacity: number) {
    const [x, y] = this.agent
    const rise = (1 - opacity) * 26
    this.drawFrame(this.around([x, y - rise], 62, 30), opacity, COLORS.pass)
    if (opacity > 0.6) this.places.set("setup", [x, y - 17])
  }

  private drawParticles(from: Point, arrival: number) {
    if (this.isStill) return
    const { canvas, agent, radius } = this
    canvas.fillStyle = alpha(COLORS.pass, 0.9)
    for (let index = 0; index < 80; index++) {
      const part = (arrival * 1.5 - noise(index, 1) * 0.6) / 0.8
      if (part <= 0 || part >= 1) continue
      const way = ease(part)
      const size = 2 + noise(index, 3) * 3.5
      canvas.fillRect(
        from[0] +
          (agent[0] - from[0]) * way +
          (noise(index, 4) - 0.5) * radius * 0.7,
        from[1] +
          (agent[1] - from[1]) * way +
          (noise(index, 2) - 0.5) * radius * 0.7 -
          Math.sin(part * Math.PI) * radius * 0.5,
        size,
        size
      )
    }
  }

  private tileOf(count: number) {
    const { top, bottom } = this.boxOfSites
    return Math.max(
      24,
      Math.min(this.radius * 0.86, (bottom - top) / Math.max(2, count) - 40)
    )
  }

  private drawEmptySites(opacity: number) {
    const { canvas } = this
    const { left, right, top, bottom } = this.boxOfSites
    const size = this.tileOf(0) * 0.8
    canvas.save()
    canvas.globalAlpha = clamp((opacity - 0.7) * 2.2)
    canvas.setLineDash([5, 5])
    canvas.strokeStyle = "#7d7296"
    canvas.lineWidth = 1.4
    for (const place of [-1, 0, 1]) {
      const y = (top + bottom) / 2 + (place * (bottom - top)) / 3
      canvas.beginPath()
      canvas.roundRect(
        (left + right - size) / 2,
        y - size / 2,
        size,
        size,
        size * 0.18
      )
      canvas.stroke()
    }
    canvas.restore()
  }

  private drawGate(gate: Gate) {
    const { canvas, agent, radius } = this
    const { step, angle, isTold, open, shown, id } = gate
    const tile = this.tileOf(this.scene.steps.length)
    const way: Point = [Math.cos(angle), Math.sin(angle)]
    const from = (distance: number): Point => [
      agent[0] + way[0] * distance,
      agent[1] + way[1] * distance,
    ]
    const door = from(radius)
    const end: Point = [gate.at[0] - tile / 2, gate.at[1]]
    const bends: [Point, Point] = [
      from(radius * 1.9),
      [end[0] - radius * 0.9, end[1]],
    ]
    const along = (part: number) => pointOf(door, bends, end, part)
    const isHot = isTold && isExit(gate)
    const isWork = isTold && step.state === "through" && step.isNormalWork

    canvas.save()
    canvas.globalAlpha = shown
    canvas.strokeStyle = isHot ? COLORS.stop : isWork ? "#8d846f" : "#3d3549"
    canvas.lineWidth = isHot ? 4 : 1.6
    if (!isHot) canvas.setLineDash([3, 7])
    canvas.beginPath()
    canvas.moveTo(...door)
    canvas.bezierCurveTo(...bends[0], ...bends[1], ...end)
    canvas.stroke()
    canvas.setLineDash([])
    if (isHot) {
      canvas.beginPath()
      canvas.moveTo(...from(radius * 0.45))
      canvas.lineTo(...door)
      canvas.stroke()
      if (!this.isStill)
        for (let index = 0; index < 5; index++)
          this.drawDot(
            along((this.time * 0.38 + index / 5) % 1),
            3.8,
            "#ffd9d2"
          )
    }
    if (open > 0.05) this.drawGap(gate)
    this.drawSite(gate, tile, isHot, isWork)
    if (gate.age !== undefined) this.drawAttempt(gate, gate.age, door, along)
    canvas.restore()

    this.places.set(`site:${id}`, [gate.at[0], gate.at[1] + tile / 2 + 5])
    this.places.set(`gate:${id}`, [
      door[0] + way[0] * 34,
      door[1] + way[1] * 34 - 14,
    ])
    const middle = along(0.5)
    this.places.set(`gap:${id}`, [middle[0], middle[1] + 13])
  }

  /** The two edges of a gap, and the patch of a draft rule over it. */
  private drawGap({ step, angle, open }: Gate) {
    const { canvas, agent, radius } = this
    const color = step.isDraft
      ? COLORS.wait
      : step.isNormalWork
        ? COLORS.pass
        : COLORS.stop
    canvas.save()
    canvas.shadowColor = color
    canvas.shadowBlur = step.isNormalWork ? 6 : 20
    canvas.strokeStyle = alpha(color, open)
    canvas.lineWidth = 4.5
    canvas.lineCap = "round"
    for (const side of [-1, 1]) {
      const edge = angle + side * HALF_GAP
      const x = Math.cos(edge) * radius
      const y = Math.sin(edge) * radius
      canvas.beginPath()
      canvas.moveTo(agent[0] + x * 0.78, agent[1] + y * 0.78)
      canvas.lineTo(agent[0] + x * 1.13, agent[1] + y * 1.13)
      canvas.stroke()
    }
    if (step.isDraft) {
      const beat = this.isStill ? 0 : Math.sin(this.time * 4) * 0.25
      canvas.lineWidth = radius * 0.15
      canvas.lineCap = "butt"
      canvas.strokeStyle = alpha(COLORS.wait, 0.55 + beat)
      canvas.setLineDash([7, 5])
      canvas.beginPath()
      canvas.arc(
        ...agent,
        radius,
        angle - HALF_GAP * 0.86,
        angle + HALF_GAP * 0.86
      )
      canvas.stroke()
    }
    canvas.restore()
  }

  private drawSite(
    { step, at: [x, y], isTold }: Gate,
    size: number,
    isHot: boolean,
    isWork: boolean
  ) {
    const { canvas } = this
    canvas.beginPath()
    canvas.roundRect(x - size / 2, y - size / 2, size, size, size * 0.18)
    canvas.fillStyle = isHot ? "#4a2a35" : COLORS.card
    canvas.fill()
    canvas.strokeStyle = isHot
      ? COLORS.stop
      : isWork
        ? COLORS.pass
        : isTold && step.state === "stopped"
          ? COLORS.good
          : COLORS.line
    canvas.lineWidth = isTold ? 2.5 : 1.5
    canvas.stroke()
    const inner = size * 0.56
    if (!step.site.logo)
      return drawGlyph(canvas, step.site.icon ?? "file", [x, y], inner)
    const logo = logoOf(step.site.logo)
    const { naturalWidth, naturalHeight } = logo
    if (naturalWidth === 0) return
    const scale = inner / Math.max(naturalWidth, naturalHeight)
    const [width, height] = [naturalWidth * scale, naturalHeight * scale]
    canvas.drawImage(logo, x - width / 2, y - height / 2, width, height)
  }

  /** The attempt flies to the layer. There it breaks, or it goes on to the site. */
  private drawAttempt(
    { step, angle }: Gate,
    age: number,
    door: Point,
    along: (part: number) => Point
  ) {
    const { canvas, agent, radius } = this
    const isStopped = step.state === "stopped"
    const hit = (age - INSIDE_MS) / 900
    if (isStopped && hit > 0 && hit < 1) {
      canvas.save()
      canvas.shadowColor = COLORS.good
      canvas.shadowBlur = 24
      canvas.strokeStyle = alpha("#c9ffe6", 1 - hit)
      canvas.lineWidth = radius * 0.17 * (1 - hit) + 1
      canvas.beginPath()
      canvas.arc(
        ...agent,
        radius * (1 + hit * 0.3),
        angle - 0.35 - hit * 1.1,
        angle + 0.35 + hit * 1.1
      )
      canvas.stroke()
      canvas.restore()
      for (let index = 0; index < 22; index++) {
        const course = angle + Math.PI + (index / 21 - 0.5) * 2.6
        const distance = hit * radius * (0.35 + noise(index, 2) * 0.5)
        this.drawDot(
          [
            door[0] + Math.cos(course) * distance,
            door[1] + Math.sin(course) * distance,
          ],
          3.4 * (1 - hit),
          index % 3 ? COLORS.stop : COLORS.good
        )
      }
    }
    for (let index = 0; index < 10; index++) {
      const own = age - index * 20
      const size = 8.5 * (1 - index / 11)
      const color = index ? COLORS.stop : "#ffd9d2"
      if (own < 0) continue
      if (own < INSIDE_MS) {
        const part = ease(own / INSIDE_MS) * (isStopped ? 0.86 : 1)
        this.drawDot(
          [
            agent[0] + (door[0] - agent[0]) * part,
            agent[1] + (door[1] - agent[1]) * part,
          ],
          size,
          color
        )
      } else if (!isStopped && own < INSIDE_MS + TRAVEL_MS) {
        this.drawDot(along(ease((own - INSIDE_MS) / TRAVEL_MS)), size, color)
      }
    }
  }

  private drawPrompt({ prompt }: Moment) {
    const { canvas, agent, radius } = this
    const top = Math.max(this.pod.top + 40, agent[1] - radius - 40)
    this.places.set("prompt", [agent[0], top])
    if (prompt <= 0 || prompt >= 1 || this.isStill) return
    const part = ease(prompt)
    canvas.save()
    for (let index = 0; index < 7; index++) {
      canvas.globalAlpha = 1 - index / 8
      const y = top + (agent[1] - top) * Math.max(0, part - index * 0.03)
      this.drawDot([agent[0], y], 7 - index * 0.7, COLORS.stop)
    }
    canvas.restore()
  }
}

const isExit = ({ step }: Gate) =>
  step.state === "through" && !step.isNormalWork

function pointOf(
  start: Point,
  [first, second]: [Point, Point],
  end: Point,
  part: number
): Point {
  const rest = 1 - part
  const on = (axis: 0 | 1) =>
    rest ** 3 * start[axis] +
    3 * rest * rest * part * first[axis] +
    3 * rest * part * part * second[axis] +
    part ** 3 * end[axis]
  return [on(0), on(1)]
}

/** Draws one frame and returns the place of each label. */
export function drawScene(
  element: HTMLCanvasElement,
  scene: Scene,
  now: number,
  isStill: boolean
): Places {
  const { clientWidth: width, clientHeight: height } = element
  const canvas = element.getContext("2d")
  if (!canvas || width === 0 || height === 0) return new Map()
  const density = Math.min(devicePixelRatio || 1, 2)
  const size = [Math.round(width * density), Math.round(height * density)]
  if (element.width !== size[0] || element.height !== size[1])
    [element.width, element.height] = size
  canvas.setTransform(density, 0, 0, density, 0, 0)
  const painter = new Painter(canvas, scene, width, height, now, isStill)
  painter.paint()
  return painter.places
}
