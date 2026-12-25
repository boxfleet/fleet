import { useFrame } from "@react-three/fiber"
import { useEffect, useRef, useState, type RefObject } from "react"
import { Color, Object3D, Vector3, type InstancedMesh } from "three"

import { accepts, type Filter } from "@/lib/filter"
import { destinationIdOf, LOCAL_ID, type FleetBox } from "@/lib/fleet-model"
import { onTraffic } from "@/lib/story"
import type { Decision } from "@/shared/types"
import { alongArc, exitPoint } from "./layout"
import type { ShieldHandle } from "./shield"

const MAX_PACKETS = 160
const TRAIL = 7
const TRAVEL_MS = 1_500
const INSIDE_MS = 380
const COLORS = {
  pass: new Color("#f3e3bf").multiplyScalar(1.15),
  stop: new Color("#ff6f5b").multiplyScalar(1.6),
  leak: new Color("#fbb315").multiplyScalar(1.3),
}

interface Packet {
  from: Vector3
  gate: Vector3
  to: Vector3
  fate: keyof typeof COLORS
  decision: Decision
  startAt: number
  hasHit: boolean
}

/** Each call leaves its box. A denied one ends at the shield of that box, where Box stops it. */
export function Packets({
  boxes,
  filter,
  boxPlaces,
  appPlaces,
  shields,
  onDeny,
  still,
}: {
  boxes: FleetBox[]
  filter: Filter
  boxPlaces: Map<string, Vector3>
  appPlaces: Map<string, Vector3>
  shields: RefObject<Map<string, ShieldHandle>>
  /** Runs when a denied call meets the shield, also when log-only mode lets it through. */
  onDeny: (decision: Decision) => void
  still: boolean
}) {
  const mesh = useRef<InstancedMesh>(null)
  const packets = useRef<Packet[]>([])
  const [dummy] = useState(() => new Object3D())
  const [aim] = useState(() => new Vector3())
  const latest = useRef({ boxes, filter, boxPlaces, appPlaces })
  useEffect(() => {
    latest.current = { boxes, filter, boxPlaces, appPlaces }
  })

  useEffect(
    () =>
      onTraffic((decisions) => {
        if (document.hidden) return
        const { boxes, filter, boxPlaces, appPlaces } = latest.current
        for (const decision of decisions) {
          const app = destinationIdOf(decision)
          const box = boxes.find(({ run }) => run.runId === decision.runId)
          const from = boxPlaces.get(decision.runId)
          if (!app || !box || !from) continue
          const denied = decision.verdict === "deny"
          if (!accepts(filter, { ...box, app, denied })) continue
          const stopped = denied && decision.enforced
          const to =
            app === LOCAL_ID
              ? new Vector3(from.x, from.y + 4, from.z)
              : appPlaces.get(app)
          if (!to || (app === LOCAL_ID && !denied)) continue
          packets.current.push({
            from,
            to,
            gate: exitPoint(from, to),
            fate: stopped ? "stop" : denied ? "leak" : "pass",
            decision,
            startAt: performance.now() + Math.random() * 350,
            hasHit: false,
          })
        }
        packets.current = packets.current.slice(-MAX_PACKETS)
      }),
    []
  )

  useFrame(() => {
    if (!mesh.current) return
    const now = performance.now()
    let used = 0
    const put = (place: Vector3, size: number, color: Color) => {
      dummy.position.copy(place)
      dummy.scale.setScalar(size)
      dummy.updateMatrix()
      mesh.current!.setMatrixAt(used, dummy.matrix)
      mesh.current!.setColorAt(used, color)
      used++
    }
    packets.current = packets.current.filter((packet) => {
      const age = now - packet.startAt
      if (age < 0) return true
      if (packet.fate !== "pass" && age >= INSIDE_MS && !packet.hasHit) {
        packet.hasHit = true
        onDeny(packet.decision)
        if (packet.fate === "stop") {
          aim.subVectors(packet.gate, packet.from).normalize()
          shields.current.get(packet.decision.runId)?.hit(aim)
        }
      }
      if (packet.fate === "stop" && age >= INSIDE_MS) return false
      if (age > INSIDE_MS + TRAVEL_MS) return false
      if (still) return true
      const isInside = age < INSIDE_MS
      for (let step = 0; step < TRAIL; step++) {
        const at = age - step * 34
        if (at < 0) break
        const size = 0.1 * (1 - step / TRAIL)
        if (at < INSIDE_MS) {
          aim.lerpVectors(packet.from, packet.gate, at / INSIDE_MS)
        } else {
          const t = (at - INSIDE_MS) / TRAVEL_MS
          alongArc(packet.gate, packet.to, t * t * (3 - 2 * t), aim)
        }
        put(
          aim,
          size,
          COLORS[isInside && packet.fate !== "stop" ? "pass" : packet.fate]
        )
      }
      return true
    })
    mesh.current.count = used
    mesh.current.instanceMatrix.needsUpdate = true
    if (mesh.current.instanceColor)
      mesh.current.instanceColor.needsUpdate = true
  })

  return (
    <instancedMesh
      ref={mesh}
      args={[undefined, undefined, MAX_PACKETS * TRAIL]}
      frustumCulled={false}
      raycast={() => null}
    >
      <sphereGeometry args={[1, 10, 10]} />
      <meshBasicMaterial toneMapped={false} />
    </instancedMesh>
  )
}
