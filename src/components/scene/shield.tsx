import { useFrame } from "@react-three/fiber"
import { useImperativeHandle, useRef, useState, type Ref } from "react"
import {
  AdditiveBlending,
  BufferAttribute,
  Color,
  DoubleSide,
  IcosahedronGeometry,
  Vector3,
  type ShaderMaterial,
} from "three"

import type { Coverage } from "@/shared/coverage"
import { SHIELD_RADIUS } from "./layout"

const LOOKS: Record<
  Coverage,
  { color: string; closed: number; strength: number }
> = {
  enforced: { color: "#5ecf9f", closed: 1, strength: 1 },
  log_only: { color: "#fbb315", closed: 0.5, strength: 1 },
  pending: { color: "#fbb315", closed: 0, strength: 1 },
  refused: { color: "#ff6f5b", closed: 0.3, strength: 1.2 },
  silent: { color: "#aca3b5", closed: 1, strength: 0.35 },
  ended: { color: "#aca3b5", closed: 0, strength: 0.2 },
}

/** Each facet carries its own corners and its turn, so that the shield closes facet by facet. */
function facets() {
  const geometry = new IcosahedronGeometry(SHIELD_RADIUS, 3)
  const { count } = geometry.attributes.position
  const corners = new Float32Array(count * 3)
  const turns = new Float32Array(count)
  const position = geometry.attributes.position
  for (let i = 0; i < count; i += 3) {
    const height =
      (position.getY(i) + position.getY(i + 1) + position.getY(i + 2)) / 3
    const scatter = Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1
    const turn = ((height / SHIELD_RADIUS + 1) / 2) * 0.75 + scatter * 0.24
    for (let corner = 0; corner < 3; corner++) {
      corners[(i + corner) * 3 + corner] = 1
      turns[i + corner] = turn
    }
  }
  geometry.setAttribute("corner", new BufferAttribute(corners, 3))
  geometry.setAttribute("turn", new BufferAttribute(turns, 1))
  return geometry
}
const GEOMETRY = facets()

const VERTEX = /* glsl */ `
  attribute vec3 corner;
  attribute float turn;
  varying vec3 vCorner;
  varying float vTurn;
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec3 vPlace;
  void main() {
    vCorner = corner;
    vTurn = turn;
    vPlace = normalize(position);
    vec4 view = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normalize(position));
    vView = normalize(-view.xyz);
    gl_Position = projectionMatrix * view;
  }
`

const FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uHitColor;
  uniform vec3 uHit;
  uniform float uHitAge;
  uniform float uClosed;
  uniform float uFlash;
  uniform float uStrength;
  varying vec3 vCorner;
  varying float vTurn;
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec3 vPlace;
  void main() {
    float nearest = min(min(vCorner.x, vCorner.y), vCorner.z);
    float line = 1.0 - smoothstep(0.0, fwidth(nearest) * 1.6, nearest);
    float rim = pow(1.0 - abs(dot(vNormal, vView)), 2.4);
    float shut = step(vTurn, uClosed);
    float front = shut * smoothstep(0.16, 0.0, uClosed - vTurn) * step(uClosed, 0.995);
    float glow = shut * (0.035 + rim * 0.6 + line * (0.1 + rim * 0.5));
    glow += (1.0 - shut) * line * 0.06;
    glow += front * 1.3 + shut * uFlash * (0.2 + line * 0.9);
    float away = acos(clamp(dot(vPlace, uHit), -1.0, 1.0));
    float fade = max(0.0, 1.0 - uHitAge);
    float ring = smoothstep(0.24, 0.0, abs(away - uHitAge * 1.9)) * fade;
    float spot = smoothstep(0.5, 0.0, away) * fade * fade;
    float hit = (ring * (0.35 + line) + spot * 1.4) * step(uHitAge, 1.0);
    vec3 color = uColor * glow * uStrength + uHitColor * hit * 2.4;
    gl_FragColor = vec4(color, 1.0);
  }
`

const HIT_MS = 1_200

export interface ShieldHandle {
  hit: (direction: Vector3) => void
}

export function Shield({
  coverage,
  faint,
  onClosed,
  ref,
}: {
  coverage: Coverage
  faint: boolean
  /** Runs each time the shield starts to close, which is when the box proves its policy. */
  onClosed: () => void
  ref: Ref<ShieldHandle>
}) {
  const material = useRef<ShaderMaterial>(null)
  const last = useRef(coverage)
  const [uniforms] = useState(() => ({
    uColor: { value: new Color(LOOKS[coverage].color) },
    uHitColor: { value: new Color("#ff6f5b") },
    uHit: { value: new Vector3(0, 1, 0) },
    uHitAge: { value: 2 },
    uClosed: { value: LOOKS[coverage].closed },
    uFlash: { value: 0 },
    uStrength: { value: LOOKS[coverage].strength },
  }))
  const [goal] = useState(() => new Color())

  useImperativeHandle(
    ref,
    () => ({
      hit(direction) {
        if (!material.current) return
        material.current.uniforms.uHit.value.copy(direction)
        material.current.uniforms.uHitAge.value = 0
      },
    }),
    []
  )

  useFrame((_, delta) => {
    if (!material.current) return
    const { uColor, uHitAge, uClosed, uFlash, uStrength } =
      material.current.uniforms
    const look = LOOKS[coverage]
    if (last.current !== coverage) {
      if (coverage === "enforced" || coverage === "log_only") {
        uClosed.value = 0
        uColor.value.set(look.color)
        uFlash.value = 1
        onClosed()
      }
      last.current = coverage
    }
    uColor.value.lerp(goal.set(look.color), 1 - Math.exp(-delta * 6))
    const speed = look.closed < uClosed.value ? 2.6 : 0.85
    const step = Math.sign(look.closed - uClosed.value) * speed * delta
    uClosed.value =
      Math.abs(look.closed - uClosed.value) <= Math.abs(step)
        ? look.closed
        : uClosed.value + step
    uFlash.value *= Math.exp(-delta * 1.8)
    uStrength.value +=
      (look.strength * (faint ? 0.18 : 1) - uStrength.value) *
      (1 - Math.exp(-delta * 7))
    if (uHitAge.value < 2) uHitAge.value += (delta * 1000) / HIT_MS
  })

  return (
    <mesh geometry={GEOMETRY} renderOrder={2} raycast={() => null}>
      <shaderMaterial
        ref={material}
        uniforms={uniforms}
        vertexShader={VERTEX}
        fragmentShader={FRAGMENT}
        blending={AdditiveBlending}
        side={DoubleSide}
        depthWrite={false}
        transparent
      />
    </mesh>
  )
}
