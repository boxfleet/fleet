import { CanvasTexture, SRGBColorSpace } from "three"

import { AGENTS, type Service } from "@/shared/services"
import type { AgentKind } from "@/shared/types"
import { at } from "@/lib/base"

const SIZE = 256
const textures = new Map<string, CanvasTexture>()

interface Tile {
  key: string
  logo?: string
  invert?: boolean
  glyph?: (context: CanvasRenderingContext2D) => void
}

/** Draws a logo on a card, once for each logo. The picture appears when its file arrives. */
function tileTexture({ key, logo, invert, glyph }: Tile): CanvasTexture {
  const known = textures.get(key)
  if (known) return known
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = SIZE
  const context = canvas.getContext("2d")!
  context.fillStyle = "#241f2d"
  context.fillRect(0, 0, SIZE, SIZE)
  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  texture.anisotropy = 8
  textures.set(key, texture)
  if (glyph) glyph(context)
  if (logo) {
    const image = new Image()
    image.onload = () => {
      const room = SIZE * 0.6
      const ratio = image.naturalWidth / image.naturalHeight || 1
      const width = ratio > 1 ? room : room * ratio
      const height = ratio > 1 ? room / ratio : room
      if (invert) context.filter = "invert(1)"
      context.drawImage(
        image,
        (SIZE - width) / 2,
        (SIZE - height) / 2,
        width,
        height
      )
      texture.needsUpdate = true
    }
    image.src = at(`/logos/${logo}.svg`)
  }
  return texture
}

const letter = (name: string) => (context: CanvasRenderingContext2D) => {
  context.fillStyle = "#f3eee6"
  context.font = `600 ${SIZE * 0.5}px "Archivo Variable", sans-serif`
  context.textAlign = "center"
  context.textBaseline = "middle"
  context.fillText(
    (name.match(/[a-z0-9]/i)?.[0] ?? "?").toUpperCase(),
    SIZE / 2,
    SIZE * 0.54
  )
}

/** The same Lucide icons that the 2D views use for agents without a logo. */
const ICONS = {
  strands:
    "M14.5 4.5a2.5 2.5 0 1 1-5 0a2.5 2.5 0 1 1 5 0 M10.2 6.3l-3.9 3.9 M7 12a2.5 2.5 0 1 1-5 0a2.5 2.5 0 1 1 5 0 M7 12h10 M22 12a2.5 2.5 0 1 1-5 0a2.5 2.5 0 1 1 5 0 M13.8 17.7l3.9-3.9 M14.5 19.5a2.5 2.5 0 1 1-5 0a2.5 2.5 0 1 1 5 0",
  custom:
    "M12 8V4H8 M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2 M2 14h2 M20 14h2 M15 13v2 M9 13v2",
}

const icon = (path: string) => (context: CanvasRenderingContext2D) => {
  context.save()
  context.translate(SIZE * 0.23, SIZE * 0.23)
  context.scale((SIZE * 0.54) / 24, (SIZE * 0.54) / 24)
  context.strokeStyle = "#f3eee6"
  context.lineWidth = 1.8
  context.lineCap = context.lineJoin = "round"
  context.stroke(new Path2D(path))
  context.restore()
}

export const serviceTexture = ({ id, name, logo, invertLogo }: Service) =>
  tileTexture({
    key: `service ${id}`,
    logo,
    invert: invertLogo,
    glyph: logo ? undefined : letter(name),
  })

export const agentTexture = (agent: AgentKind) =>
  tileTexture({
    key: `agent ${agent}`,
    logo: AGENTS[agent].logo,
    glyph: AGENTS[agent].logo
      ? undefined
      : icon(agent === "strands" ? ICONS.strands : ICONS.custom),
  })
