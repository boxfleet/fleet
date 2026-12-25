import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http"
import { gunzipSync } from "node:zlib"

import { isBlockableHost } from "../src/shared/policy.ts"
import { AGENTS } from "../src/shared/services.ts"
import type {
  AgentKind,
  AttackEvent,
  BoxProfile,
  Revision,
} from "../src/shared/types.ts"
import type { Fleet } from "./fleet.ts"
import {
  decodeJson,
  decodeProtobuf,
  type OtlpRecord,
  type Signal,
} from "./otlp.ts"
import type { RevisionStore } from "./revisions.ts"

const MAX_BODY_BYTES = 8 * 1024 * 1024
const MAX_POLICY_BYTES = 256 * 1024
const FLUSH_MS = 100
const HEARTBEAT_MS = 2_000
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"])

class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY_BYTES)
      throw new HttpError(413, "The body is too large.")
    chunks.push(chunk)
  }
  const body = Buffer.concat(chunks)
  return request.headers["content-encoding"] === "gzip"
    ? gunzipSync(body, { maxOutputLength: MAX_BODY_BYTES })
    : body
}

/** Stops a web page the operator visits from changing policy through this loopback port. */
function requireLocalCaller(request: IncomingMessage) {
  const hostOf = (value: string) => new URL(value).hostname
  const { host, origin } = request.headers
  if (!host || !LOOPBACK.has(hostOf(`http://${host}`))) {
    throw new HttpError(403, "The API answers on a loopback host name only.")
  }
  if (origin && (origin === "null" || !LOOPBACK.has(hostOf(origin)))) {
    throw new HttpError(403, "The API refuses other origins.")
  }
}

async function readJson(
  request: IncomingMessage
): Promise<Record<string, unknown>> {
  if (!request.headers["content-type"]?.startsWith("application/json")) {
    throw new HttpError(415, "Send application/json.")
  }
  try {
    const value = JSON.parse((await readBody(request)).toString("utf8"))
    if (value && typeof value === "object") return value
  } catch (error) {
    if (error instanceof HttpError) throw error
  }
  throw new HttpError(400, "The body is not a JSON object.")
}

function hostsIn(body: Record<string, unknown>): string[] {
  const hosts = body.hosts
  if (
    !Array.isArray(hosts) ||
    hosts.length === 0 ||
    !hosts.every((h) => typeof h === "string")
  ) {
    throw new HttpError(400, "Send `hosts`, a list of host names.")
  }
  const invalid = hosts.find((host) => !isBlockableHost(host))
  if (invalid !== undefined)
    throw new HttpError(400, `Not a host name: ${invalid}`)
  return hosts
}

function profileIn(value: unknown): BoxProfile {
  const { boxName, name, agent, group, simulated } = (value ?? {}) as Record<
    string,
    unknown
  >
  if (
    typeof boxName !== "string" ||
    typeof name !== "string" ||
    typeof group !== "string" ||
    !Object.hasOwn(AGENTS, String(agent))
  ) {
    throw new HttpError(
      400,
      "A profile needs `boxName`, `name`, `group` and a known `agent`."
    )
  }
  return {
    boxName,
    name,
    group,
    agent: agent as AgentKind,
    simulated: simulated === true,
  }
}

/** The operator sets these headers on a box's telemetry target, where the agent cannot change them. */
function registerSender(
  fleet: Fleet,
  headers: IncomingMessage["headers"],
  records: OtlpRecord[]
) {
  const header = (key: string) => {
    const value = headers[key]
    return typeof value === "string" ? value.slice(0, 64) : undefined
  }
  const name = header("x-fleet-box")
  if (!name) return
  const agent = header("x-fleet-agent") ?? ""
  const ids = new Set(records.map((r) => r.resource["strands.box.name"]))
  for (const boxName of ids) {
    if (typeof boxName !== "string") continue
    fleet.register({
      boxName,
      name,
      group: header("x-fleet-group") ?? "Unassigned",
      agent: Object.hasOwn(AGENTS, agent) ? (agent as AgentKind) : "custom",
      simulated: false,
    })
  }
}

function send(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "content-type": "application/json" })
  response.end(JSON.stringify(body))
}

export function createHub(fleet: Fleet, store: RevisionStore): Server {
  for (const revision of store.revisions) fleet.publish(revision)
  /** Each open stream, with the names of the boxes that its reader can attack for the demo. */
  const streams = new Map<ServerResponse, string[]>()

  const flush = setInterval(() => {
    const delta = fleet.takeDelta()
    if (!delta) return
    const event = `event: delta\ndata: ${JSON.stringify(delta)}\n\n`
    for (const stream of streams.keys()) {
      if (stream.writableNeedDrain) stream.destroy()
      else stream.write(event)
    }
  }, FLUSH_MS)

  const heartbeat = setInterval(() => {
    for (const stream of streams.keys())
      stream.write("event: heartbeat\ndata: {}\n\n")
  }, HEARTBEAT_MS)

  async function otlp(
    signal: Signal,
    request: IncomingMessage,
    response: ServerResponse
  ) {
    const body = await readBody(request)
    const json = request.headers["content-type"]?.startsWith("application/json")
    let records
    try {
      records = json
        ? decodeJson(signal, body.toString("utf8"))
        : decodeProtobuf(signal, body)
    } catch {
      throw new HttpError(400, "The body is not an OTLP request.")
    }
    fleet.ingest(records)
    registerSender(fleet, request.headers, records)
    // An empty message is a full success in both OTLP encodings.
    response.writeHead(200, {
      "content-type": json ? "application/json" : "application/x-protobuf",
    })
    response.end(json ? "{}" : undefined)
  }

  function publish(
    change: Partial<Pick<Revision, "base" | "blockedHosts" | "allowedHosts">>,
    note: string,
    response: ServerResponse
  ) {
    const { base, blockedHosts, allowedHosts } = { ...store.current, ...change }
    const revision = store.publish(base, blockedHosts, allowedHosts, note)
    fleet.publish(revision)
    send(response, 201, revision)
  }

  async function api(
    route: string,
    query: URLSearchParams,
    request: IncomingMessage,
    response: ServerResponse
  ) {
    requireLocalCaller(request)
    const { blockedHosts, allowedHosts } = store.current
    switch (route) {
      case "GET /api/stream":
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-store",
        })
        response.write(
          `event: snapshot\ndata: ${JSON.stringify(fleet.snapshot())}\n\n`
        )
        streams.set(response, query.get("plays")?.split(",") ?? [])
        response.on("close", () => streams.delete(response))
        return
      case "GET /api/fleet":
        return send(response, 200, fleet.snapshot())
      case "POST /api/profiles": {
        const { profiles } = await readJson(request)
        if (!Array.isArray(profiles))
          throw new HttpError(400, "Send `profiles`, a list.")
        profiles.map(profileIn).forEach((profile) => fleet.register(profile))
        return send(response, 200, { registered: profiles.length })
      }
      case "POST /api/refusals": {
        const { box, fileName, reason } = await readJson(request)
        if (typeof box !== "string" || typeof reason !== "string")
          throw new HttpError(400, "Send `box`, `fileName` and `reason`.")
        // A late report about an earlier policy says nothing about the current one.
        const isCurrent = fileName === store.current.fileName
        return send(response, 200, {
          recorded: isCurrent
            ? fleet.refuse(box, fileName, reason.slice(0, 1000))
            : 0,
        })
      }
      case "POST /api/block": {
        const hosts = hostsIn(await readJson(request))
        return publish(
          { blockedHosts: [...new Set([...blockedHosts, ...hosts])] },
          `Block ${hosts.join(", ")}`,
          response
        )
      }
      case "POST /api/unblock": {
        const hosts = hostsIn(await readJson(request))
        return publish(
          { blockedHosts: blockedHosts.filter((h) => !hosts.includes(h)) },
          `Unblock ${hosts.join(", ")}`,
          response
        )
      }
      case "POST /api/allow": {
        const hosts = hostsIn(await readJson(request))
        return publish(
          { allowedHosts: [...new Set([...allowedHosts, ...hosts])] },
          `Allow ${hosts.join(", ")}`,
          response
        )
      }
      case "POST /api/disallow": {
        const hosts = hostsIn(await readJson(request))
        return publish(
          { allowedHosts: allowedHosts.filter((h) => !hosts.includes(h)) },
          `Stop allowing ${hosts.join(", ")}`,
          response
        )
      }
      case "POST /api/attack": {
        const { box } = await readJson(request)
        if (typeof box !== "string")
          throw new HttpError(400, "Send `box`, the name of a box.")
        const players = [...streams].filter(([, boxes]) => boxes.includes(box))
        if (players.length === 0) {
          throw new HttpError(
            409,
            `${box} does not take part in the attack. Start it with the simulator or \`npm run box\`.`
          )
        }
        const event: AttackEvent = { box }
        for (const [stream] of players)
          stream.write(`event: attack\ndata: ${JSON.stringify(event)}\n\n`)
        return send(response, 202, { startedAt: Date.now() })
      }
      case "POST /api/policy": {
        const { text, note } = await readJson(request)
        if (
          typeof text !== "string" ||
          !text.trim() ||
          text.length > MAX_POLICY_BYTES
        ) {
          throw new HttpError(400, "Send `text`, the policy, up to 256 KiB.")
        }
        return publish(
          { base: text },
          typeof note === "string" && note ? note : "Edit policy",
          response
        )
      }
      default:
        throw new HttpError(404, "Not found.")
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const { pathname, searchParams } = new URL(request.url ?? "/", "http://hub")
    const route = `${request.method} ${pathname}`
    switch (route) {
      case "POST /v1/logs":
        return otlp("logs", request, response)
      case "POST /v1/traces":
        return otlp("traces", request, response)
      case "POST /v1/metrics":
        await readBody(request)
        response.writeHead(200, { "content-type": "application/x-protobuf" })
        response.end()
        return
      default:
        return api(route, searchParams, request, response)
    }
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      const status = error instanceof HttpError ? error.status : 500
      if (status === 500) console.error(error)
      if (response.headersSent) response.destroy()
      else
        send(response, status, {
          error: status === 500 ? "The hub failed." : (error as Error).message,
        })
    })
  })
  server.on("close", () => {
    clearInterval(flush)
    clearInterval(heartbeat)
  })
  return server
}
