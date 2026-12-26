import type { ReplayCall } from "../shared/replay.ts"

export interface Playback {
  /** How many calls the replay played. */
  played: number
  isPlaying: boolean
  isOver: boolean
}

const SHORTEST_MS = 6_000
const LONGEST_MS = 13_000
const MS_PER_CALL = 45
/** The last dots arrive before the result covers them. */
const SETTLE_MS = 1_700

/** Plays the calls in some seconds, whatever time they took. */
export class ReplayPlayer {
  private readonly listeners = new Set<() => void>()
  private readonly frameListeners = new Set<(share: number) => void>()
  private readonly callListeners = new Set<(calls: ReplayCall[]) => void>()
  private readonly lengthMs: number
  private readonly calls: ReplayCall[]
  private elapsed = 0
  private state: Playback = { played: 0, isPlaying: true, isOver: false }

  constructor(calls: ReplayCall[]) {
    this.calls = calls
    this.lengthMs = Math.min(
      LONGEST_MS,
      Math.max(SHORTEST_MS, calls.length * MS_PER_CALL)
    )
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  playback = () => this.state

  onFrame(listener: (share: number) => void) {
    this.frameListeners.add(listener)
    listener(this.share)
    return () => void this.frameListeners.delete(listener)
  }

  onCalls(listener: (calls: ReplayCall[]) => void) {
    this.callListeners.add(listener)
    return () => void this.callListeners.delete(listener)
  }

  run(still: boolean) {
    if (still) this.elapsed = this.lengthMs + SETTLE_MS
    let last = performance.now()
    const loop = (now: number) => {
      // A hidden tab stops the frames, so the first one after that is late.
      if (this.state.isPlaying) this.advance(Math.min(100, now - last))
      last = now
      frame = requestAnimationFrame(loop)
    }
    let frame = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(frame)
  }

  toggle = () => {
    const { isPlaying, isOver } = this.state
    if (isOver || (!isPlaying && this.share === 1)) return this.seek(0, true)
    this.update({ isPlaying: !isPlaying })
  }

  /** Moves without playing the calls in between. */
  seek = (share: number, isPlaying = false) => {
    this.elapsed = share * this.lengthMs
    this.update({ played: this.reached(), isPlaying, isOver: false })
    this.tellFrame()
  }

  private get share() {
    return Math.min(1, this.elapsed / this.lengthMs)
  }

  private reached() {
    const { share } = this
    if (share === 0) return 0
    const next = this.calls.findIndex(({ moment }) => moment > share)
    return next < 0 ? this.calls.length : next
  }

  private advance(ms: number) {
    this.elapsed += ms
    const before = this.state.played
    const played = this.reached()
    this.tellFrame()
    const isOver = this.elapsed >= this.lengthMs + SETTLE_MS
    if (played !== before || isOver)
      this.update({ played, isOver, isPlaying: !isOver })
    if (played > before) {
      const calls = this.calls.slice(before, played)
      this.callListeners.forEach((listener) => listener(calls))
    }
  }

  private tellFrame() {
    this.frameListeners.forEach((listener) => listener(this.share))
  }

  private update(change: Partial<Playback>) {
    this.state = { ...this.state, ...change }
    this.listeners.forEach((listener) => listener())
  }
}
