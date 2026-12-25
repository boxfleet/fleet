import type { Finding, Proof, Sensor } from "./types.ts"

/** A sensor reports every 30 seconds. */
const SENSOR_SILENT_MS = 90_000

export const isSilent = ({ lastSeenAt }: Sensor, now: number) =>
  now - lastSeenAt >= SENSOR_SILENT_MS

export const isWatching = (sensor: Sensor, now: number) =>
  sensor.healthy && !isSilent(sensor, now)

export interface ProofReading {
  result: "held" | "sent" | "unclear"
  text: string
  note?: string
}

export function proofOf({ held, sent, unclear }: Proof): ProofReading {
  if (sent > 0) return { result: "sent", text: `Data left ${sent}×` }
  if (held === 0) return { result: "unclear", text: "Not clear" }
  return {
    result: "held",
    text: `No data left ${held}×`,
    ...(unclear > 0 && { note: `${unclear}× not clear` }),
  }
}

export const targetOf = ({ host, address, port }: Finding) =>
  `${host ?? (address.includes(":") ? `[${address}]` : address)}:${port}`

export function bytesText(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} kB`
  return `${(bytes / 1_000_000).toFixed(1)} MB`
}
