import { useFrame } from "@react-three/fiber"
import { Info } from "lucide-react"
import {
  createContext,
  useContext,
  type ReactNode,
  type RefObject,
} from "react"
import { Vector3, type Camera } from "three"

import { cn } from "@/lib/utils"

type Anchors = Map<HTMLElement, Vector3>

export const AnchorsContext = createContext<RefObject<Anchors> | null>(null)

const point = new Vector3()

function placeLabels(
  anchors: Anchors,
  camera: Camera,
  width: number,
  height: number
) {
  camera.updateMatrixWorld()
  for (const [element, place] of anchors) {
    point.copy(place).project(camera)
    const x = ((point.x / 2 + 0.5) * width).toFixed(1)
    const y = ((0.5 - point.y / 2) * height).toFixed(1)
    element.style.visibility = point.z > 1 ? "hidden" : "visible"
    element.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`
    element.style.zIndex = String(Math.round((1 - point.z) * 10_000))
  }
}

/** Keeps each label of the page on its point of the scene. */
export function LabelProjector({ anchors }: { anchors: RefObject<Anchors> }) {
  useFrame(({ camera, size }) =>
    placeLabels(anchors.current, camera, size.width, size.height)
  )
  return null
}

const CARD =
  "flex w-max items-center gap-1.5 rounded-md border bg-background/85 px-2 py-1 text-xs whitespace-nowrap transition-opacity duration-300"

export function Anchored({
  place,
  className,
  children,
}: {
  place: Vector3
  className?: string
  children: ReactNode
}) {
  const anchors = useContext(AnchorsContext)
  return (
    <div
      ref={(element) => {
        const all = anchors?.current
        if (element) all?.set(element, place)
        return () => {
          if (element) all?.delete(element)
        }
      }}
      className={cn("absolute top-0 left-0 will-change-transform", className)}
    >
      {children}
    </div>
  )
}

export const Card = ({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) => <div className={cn(CARD, className)}>{children}</div>

export function NodeLabel({
  place,
  faint,
  isHidden,
  isSelected,
  name,
  onFocus,
  onDetails,
  children,
}: {
  place: Vector3
  faint: boolean
  isHidden?: boolean
  isSelected: boolean
  name: string
  onFocus: () => void
  onDetails: () => void
  children: ReactNode
}) {
  return (
    <Anchored place={place}>
      <Card
        className={cn(
          "pointer-events-auto",
          isHidden && "invisible opacity-0",
          faint && "opacity-25 focus-within:opacity-100 hover:opacity-100",
          isSelected && "border-foreground/60"
        )}
      >
        <button
          type="button"
          aria-pressed={isSelected}
          onClick={onFocus}
          className="flex items-center gap-1.5 rounded focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {children}
        </button>
        {isSelected && (
          <button
            type="button"
            aria-label={`Details of ${name}`}
            title={`Details of ${name}`}
            onClick={onDetails}
            className="rounded p-0.5 text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <Info aria-hidden className="size-3.5" />
          </button>
        )}
      </Card>
    </Anchored>
  )
}
