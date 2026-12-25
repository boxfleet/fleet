import { Vector3 } from "three"

import type { FleetBox } from "@/lib/fleet-model"

const PER_ROW = 7
const BOX_GAP = 3.4
const ROW_GAP = 3.6
const ROW_RISE = 1.1
const ARC_RADIUS = 14
const ARC_ANGLE = 1.12

export const MAX_BOXES = 20
export const SHIELD_RADIUS = 1.12
const BOX_Y = 1.15
export const CORE = new Vector3(0, 7.2, -6)

/** Rows of boxes, in the order of the list, with the first row nearest to the camera. */
export function placeBoxes(boxes: FleetBox[]): Map<string, Vector3> {
  const rows = Math.ceil(boxes.length / PER_ROW)
  const perRow = Math.ceil(boxes.length / rows)
  return new Map(
    boxes.map((box, index) => {
      const row = Math.floor(index / perRow)
      const inRow = Math.min(perRow, boxes.length - row * perRow)
      const x = ((index % perRow) - (inRow - 1) / 2) * BOX_GAP
      const z = ((rows - 1) / 2 - row) * ROW_GAP + 2
      return [box.run.runId, new Vector3(x, BOX_Y + row * ROW_RISE, z)]
    })
  )
}

export function placeApps(ids: string[]): Map<string, Vector3> {
  return new Map(
    ids.map((id, index) => {
      const share = ids.length === 1 ? 0.5 : index / (ids.length - 1)
      const angle = (share * 2 - 1) * ARC_ANGLE
      return [
        id,
        new Vector3(
          Math.sin(angle) * ARC_RADIUS * 1.12,
          2.6 + Math.cos(angle) * 1.2,
          2 - Math.cos(angle) * ARC_RADIUS
        ),
      ]
    })
  )
}

/** Where a call crosses the shield on its way out. */
export function exitPoint(box: Vector3, app: Vector3, into = new Vector3()) {
  return into
    .subVectors(app, box)
    .setY(Math.max(1.5, app.y - box.y))
    .normalize()
    .multiplyScalar(SHIELD_RADIUS)
    .add(box)
}

export function alongArc(
  from: Vector3,
  to: Vector3,
  t: number,
  into: Vector3
): Vector3 {
  return into
    .lerpVectors(from, to, t)
    .setY(from.y + (to.y - from.y) * t + Math.sin(Math.PI * t) * 2.4)
}
