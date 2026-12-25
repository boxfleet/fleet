import { Line } from "@react-three/drei"
import { useFrame } from "@react-three/fiber"
import { useMemo, useRef, type ComponentRef } from "react"
import { Color, Vector3 } from "three"

import type { StepResult } from "@/lib/story"
import { alongArc, exitPoint } from "./layout"

const STEPS = 40
const DELAY_S = 0.35
const FADE_S = 1
const LOOKS = {
  stopped: { color: new Color("#ff6f5b"), opacity: 1 },
  planned: { color: new Color("#ff6f5b"), opacity: 0.4 },
  through: { color: new Color("#fbb315").multiplyScalar(1.3), opacity: 1 },
}

/** Appears as the packet passes, and stays until the story ends. */
function Stroke({
  points,
  look,
  dashed,
}: {
  points: Vector3[]
  look: keyof typeof LOOKS
  dashed?: boolean
}) {
  const line = useRef<ComponentRef<typeof Line>>(null)
  const age = useRef(0)
  const { color, opacity } = LOOKS[look]
  useFrame((_, delta) => {
    if (!line.current || age.current > DELAY_S + FADE_S) return
    age.current += delta
    const share = Math.max(0, Math.min(1, (age.current - DELAY_S) / FADE_S))
    line.current.material.opacity = share * opacity
  })
  return (
    <Line
      ref={line}
      points={points}
      color={color}
      lineWidth={dashed ? 1.4 : 2.8}
      dashed={dashed}
      dashSize={0.22}
      gapSize={0.22}
      transparent
      opacity={0}
      depthWrite={false}
      toneMapped={false}
      raycast={() => null}
    />
  )
}

/** The path of one attempt: up to the shield that stopped it, or all the way to the place it reached. */
export function Trail({
  box,
  app,
  result,
}: {
  box: Vector3
  app: Vector3
  result: StepResult
}) {
  const { gate, arc } = useMemo(() => {
    const gate = exitPoint(box, app)
    const arc = Array.from({ length: STEPS + 1 }, (_, step) =>
      alongArc(gate, app, step / STEPS, new Vector3())
    )
    return { gate, arc }
  }, [box, app])
  if (result === "through")
    return <Stroke points={[box, ...arc]} look="through" />
  return (
    <>
      <Stroke points={[box, gate]} look="stopped" />
      <Stroke points={arc} look="planned" dashed />
      <mesh position={gate} raycast={() => null}>
        <sphereGeometry args={[0.09, 12, 12]} />
        <meshBasicMaterial color={LOOKS.stopped.color} toneMapped={false} />
      </mesh>
    </>
  )
}
