import { useCallback, useSyncExternalStore } from "react"

export interface Filter {
  boxes: string[]
  apps: string[]
  team: string | undefined
  deniedOnly: boolean
}

export const NO_FILTER: Filter = {
  boxes: [],
  apps: [],
  team: undefined,
  deniedOnly: false,
}

export const isFiltered = ({ boxes, apps, team, deniedOnly }: Filter) =>
  boxes.length > 0 || apps.length > 0 || team !== undefined || deniedOnly

export interface Traffic {
  name: string
  group: string
  app: string
  denied: boolean
}

export const acceptsBox = (
  { boxes, team }: Filter,
  { name, group }: Pick<Traffic, "name" | "group">
) =>
  (boxes.length === 0 || boxes.includes(name)) &&
  (team === undefined || team === group)

export const acceptsApp = ({ apps }: Filter, app: string) =>
  apps.length === 0 || apps.includes(app)

export const accepts = (filter: Filter, traffic: Traffic) =>
  acceptsBox(filter, traffic) &&
  acceptsApp(filter, traffic.app) &&
  (!filter.deniedOnly || traffic.denied)

export const toggled = (values: string[], value: string) =>
  values.includes(value)
    ? values.filter((known) => known !== value)
    : [...values, value]

const TABS = [
  "live",
  "blocked",
  "observed",
  "paths",
  "fleet",
  "policy",
  "test",
] as const
export type Tab = (typeof TABS)[number]

/** What the address bar holds, so that a link opens the same view. */
export interface Place {
  tab: Tab
  scene: boolean
  filter: Filter
  /** The agent that the Attack paths tab shows. */
  agent?: string
}

export function placeOf(search: string): Place {
  const params = new URLSearchParams(search)
  const tab = TABS.find((known) => known === params.get("tab"))
  return {
    tab: tab ?? "live",
    scene: params.has("3d"),
    agent: params.get("agent") ?? undefined,
    filter: {
      boxes: params.getAll("box"),
      apps: params.getAll("app"),
      team: params.get("team") ?? undefined,
      deniedOnly: params.has("denied"),
    },
  }
}

export function searchOf({ tab, scene, filter, agent }: Place): string {
  const params = new URLSearchParams()
  if (tab !== "live") params.set("tab", tab)
  if (scene) params.set("3d", "1")
  if (agent !== undefined) params.set("agent", agent)
  for (const box of filter.boxes) params.append("box", box)
  for (const app of filter.apps) params.append("app", app)
  if (filter.team !== undefined) params.set("team", filter.team)
  if (filter.deniedOnly) params.set("denied", "1")
  const search = params.toString()
  return search && `?${search}`
}

const listeners = new Set<() => void>()
let known = { search: "", place: placeOf("") }

function current(): Place {
  const { search } = window.location
  if (search !== known.search) known = { search, place: placeOf(search) }
  return known.place
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  window.addEventListener("popstate", listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener("popstate", listener)
  }
}

export function usePlace() {
  const place = useSyncExternalStore(subscribe, current)
  const go = useCallback((change: Partial<Place>) => {
    const next = { ...current(), ...change }
    const changesTab = next.tab !== current().tab
    const url = window.location.pathname + searchOf(next)
    if (changesTab) window.history.pushState(null, "", url)
    else window.history.replaceState(null, "", url)
    listeners.forEach((listener) => listener())
  }, [])
  return [place, go] as const
}
