import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http"
import { gunzipSync } from "node:zlib"

import { isBlockableHost } from "../src/shared/policy.ts"
import { AGENTS } from "../src/shared/services.ts"
import type { AgentKind, BoxProfile } from "../src/shared/types.ts"
import type { Fleet } from "./fleet.ts"
import { decodeJson, decodeProtobuf, type Signal } from "./otlp.ts"
import type { RevisionStore } from "./revisions.ts"

const MAX_BODY_BYTES = 8 * 1024 * 1024
const MAX_POLICY_BYTES = 256 * 1024
const FLUSH_MS = 100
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
  const { boxName, agent, group, simulated } = (value ?? {}) as Record<
    string,
    unknown
  >
  if (
    typeof boxName !== "string" ||
    typeof group !== "string" ||
    !Object.hasOwn(AGENTS, String(agent))
  ) {
    throw new HttpError(
      400,
      "A profile needs `boxName`, `group` and a known `agent`."
    )
  }
  return {
    boxName,
    group,
    agent: agent as AgentKind,
    simulated: simulated === true,
  }
}

function send(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "content-type": "application/json" })
  response.end(JSON.stringify(body))
}

export function createHub(fleet: Fleet, store: RevisionStore): Server {
  for (const revision of store.revisions) fleet.publish(revision)
  const streams = new Set<ServerResponse>()

  const flush = setInterval(() => {
    const delta = fleet.takeDelta()
    if (!delta) return
    const event = `event: delta\ndata: ${JSON.stringify(delta)}\n\n`
    for (const stream of streams) {
      if (stream.writableNeedDrain) stream.destroy()
      else stream.write(event)
    }
  }, FLUSH_MS)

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
    // An empty message is a full success in both OTLP encodings.
    response.writeHead(200, {
      "content-type": json ? "application/json" : "application/x-protobuf",
    })
    response.end(json ? "{}" : undefined)
  }

  function publish(
    base: string,
    blockedHosts: string[],
    note: string,
    response: ServerResponse
  ) {
    const revision = store.publish(base, blockedHosts, note)
    fleet.publish(revision)
    send(response, 201, revision)
  }

  async function api(
    route: string,
    request: IncomingMessage,
    response: ServerResponse
  ) {
    requireLocalCaller(request)
    const { base, blockedHosts } = store.current
    switch (route) {
      case "GET /api/stream":
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-store",
        })
        response.write(
          `event: snapshot\ndata: ${JSON.stringify(fleet.snapshot())}\n\n`
        )
        streams.add(response)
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
      case "POST /api/block": {
        const hosts = hostsIn(await readJson(request))
        const next = [...new Set([...blockedHosts, ...hosts])]
        return publish(base, next, `Block ${hosts.join(", ")}`, response)
      }
      case "POST /api/unblock": {
        const hosts = hostsIn(await readJson(request))
        const next = blockedHosts.filter((host) => !hosts.includes(host))
        return publish(base, next, `Allow ${hosts.join(", ")}`, response)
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
          text,
          blockedHosts,
          typeof note === "string" && note ? note : "Edit policy",
          response
        )
      }
      default:
        throw new HttpError(404, "Not found.")
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const { pathname } = new URL(request.url ?? "/", "http://hub")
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
        return api(route, request, response)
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
  server.on("close", () => clearInterval(flush))
  return server
}
