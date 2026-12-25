import { Vector3 } from "three"

import type { StepResult } from "@/lib/story"
import { exitPoint } from "./layout"

export interface Shot {
  target: Vector3
  position: Vector3
}

const UP = new Vector3(0, 1, 0)

/** How far each view stands behind the box, beside it and above it, and how far ahead it looks. */
const VIEWS = {
  attempt: { back: 5.6, side: 1.7, up: 2.4, ahead: 2.4, lift: 0.1 },
  stopped: { back: 3.8, side: 3.2, up: 1.9, ahead: 0.8, lift: -0.6 },
}

export const closeUp = (box: Vector3): Shot => ({
  target: box.clone().add(new Vector3(0, -0.35, 0)),
  position: box.clone().add(new Vector3(1.3, 1.6, 5.2)),
})

/** Looks over the shoulder of the box, at the place that the agent tries to reach. */
export function attackShot(
  box: Vector3,
  app: Vector3 | undefined,
  result: StepResult | undefined
): Shot {
  if (!app) {
    const { target, position } = closeUp(box)
    if (result) position.lerp(target, 0.25)
    return { target, position }
  }
  const ahead = app.clone().sub(box).setY(0).normalize()
  const side = ahead.clone().cross(UP)
  if (result === "through") {
    return {
      target: app.clone().add(new Vector3(0, -0.5, 0)),
      position: box
        .clone()
        .lerp(app, 0.42)
        .addScaledVector(side, 1.8)
        .setY(app.y + 2.6),
    }
  }
  const view = VIEWS[result ?? "attempt"]
  const from = result ? exitPoint(box, app) : box
  return {
    target: from
      .clone()
      .addScaledVector(ahead, view.ahead)
      .add(new Vector3(0, view.lift, 0)),
    position: box
      .clone()
      .addScaledVector(ahead, -view.back)
      .addScaledVector(side, view.side)
      .add(new Vector3(0, view.up, 0)),
  }
}

/** Both boxes and the places that their attempts reached. */
export function wideShot(boxes: Vector3[]): Shot {
  const middle = boxes
    .reduce((sum, box) => sum.add(box), new Vector3())
    .divideScalar(boxes.length)
  const spread = Math.max(...boxes.map((box) => box.distanceTo(middle)))
  return {
    target: new Vector3(middle.x * 0.5 + 2.2, 2.4, -4),
    position: new Vector3(
      middle.x * 0.6 + 2.2,
      8,
      middle.z + 13 + spread * 0.8
    ),
  }
}
