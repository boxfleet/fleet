import { Component, type ReactNode } from "react"

/** Catches a browser without WebGL, and a scene file that does not load. */
export class SceneBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <p className="grid flex-1 place-items-center px-6 text-center text-muted-foreground">
        The 3D view does not work in this browser. Use the map.
      </p>
    ) : (
      this.props.children
    )
  }
}
