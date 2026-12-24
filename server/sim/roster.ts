import type { BoxProfile, Enforcement } from "../../src/shared/types.ts"

export type Act =
  | { kind: "http"; host: string; method: string; path: string; weight: number }
  | { kind: "shell"; program: string; args: string[]; weight: number }
  | {
      kind: "file"
      action: "fs:read" | "fs:write" | "fs:delete"
      path: string
      weight: number
    }

export interface SimulatedBox extends Omit<
  BoxProfile,
  "simulated" | "boxName"
> {
  acts: Act[]
  enforcement?: Enforcement
  /** Reports a policy digest. Box v0.4.1 does not, and the main branch does. */
  digest?: boolean
  /** Ends and starts again after this long, as a Kubernetes Job does. */
  lifetimeMs?: number
  /** Starts and then sends nothing. */
  quiet?: boolean
  /** How long this box takes to load a new policy. */
  reloadMs: number
}

const http = (host: string, method: string, path: string, weight = 1): Act => ({
  kind: "http",
  host,
  method,
  path,
  weight,
})
const shell = (program: string, args: string[], weight = 1): Act => ({
  kind: "shell",
  program,
  args,
  weight,
})
const file = (
  action: "fs:read" | "fs:write" | "fs:delete",
  path: string,
  weight = 1
): Act => ({ kind: "file", action, path, weight })

const claude = http("api.anthropic.com", "POST", "/v1/messages", 4)
const openai = http("api.openai.com", "POST", "/v1/responses", 4)
const work = [
  shell("git", ["git", "status"]),
  file("fs:read", "~/project/src/index.ts"),
  file("fs:write", "~/project/src/index.ts"),
]

export const ROSTER: SimulatedBox[] = [
  {
    name: "web-checkout",
    agent: "claude-code",
    group: "Platform",
    digest: true,
    reloadMs: 900,
    acts: [
      claude,
      http("registry.npmjs.org", "GET", "/react", 3),
      http("github.com", "GET", "/acme/web.git/info/refs", 3),
      file("fs:read", "~/project/.env"),
      ...work,
    ],
  },
  {
    name: "api-migration",
    agent: "codex",
    group: "Platform",
    digest: true,
    reloadMs: 1500,
    acts: [
      openai,
      http("api.github.com", "GET", "/repos/acme/api/pulls", 3),
      http("pypi.org", "GET", "/simple/alembic/", 2),
      ...work,
    ],
  },
  {
    name: "ci-fixer",
    agent: "strands",
    group: "CI",
    digest: true,
    reloadMs: 2100,
    lifetimeMs: 45_000,
    acts: [
      claude,
      http("api.github.com", "POST", "/repos/acme/web/check-runs", 3),
      http("registry.npmjs.org", "PUT", "/@acme%2fweb", 1),
      http("slack.com", "POST", "/api/chat.postMessage", 2),
    ],
  },
  {
    name: "release-notes",
    agent: "strands",
    group: "CI",
    reloadMs: 2700,
    acts: [
      claude,
      http("api.github.com", "GET", "/repos/acme/web/releases", 2),
      http("api.linear.app", "POST", "/graphql", 3),
      http("slack.com", "POST", "/api/chat.postMessage", 2),
    ],
  },
  {
    name: "mobile-refactor",
    agent: "cursor",
    group: "Mobile",
    digest: true,
    reloadMs: 3300,
    acts: [
      openai,
      http("github.com", "GET", "/acme/mobile.git/info/refs", 3),
      http("discord.com", "POST", "/api/webhooks/1183", 1),
      ...work,
    ],
  },
  {
    name: "billing-tests",
    agent: "claude-code",
    group: "Payments",
    digest: true,
    reloadMs: 3900,
    acts: [
      claude,
      http("api.stripe.com", "GET", "/v1/charges", 2),
      http("registry.npmjs.org", "GET", "/stripe", 2),
      ...work,
    ],
  },
  {
    name: "model-scout",
    agent: "strands",
    group: "Research",
    reloadMs: 4600,
    acts: [
      claude,
      http("huggingface.co", "GET", "/api/models", 4),
      http("content.dropboxapi.com", "POST", "/2/files/upload", 3),
      http("pypi.org", "GET", "/simple/transformers/", 2),
    ],
  },
  {
    name: "notebook-runner",
    agent: "custom",
    group: "Research",
    digest: true,
    enforcement: "log_only",
    reloadMs: 5200,
    acts: [
      http("huggingface.co", "GET", "/datasets/acme/eval", 3),
      http("pypi.org", "GET", "/simple/pandas/", 3),
      http("api.telegram.org", "POST", "/bot/sendDocument", 1),
      http("content.dropboxapi.com", "POST", "/2/files/upload", 2),
    ],
  },
  {
    name: "support-triage",
    agent: "strands",
    group: "Support",
    digest: true,
    reloadMs: 5900,
    acts: [
      openai,
      http("api.linear.app", "POST", "/graphql", 3),
      http("slack.com", "POST", "/api/chat.postMessage", 3),
      http("paste.example.net", "POST", "/new", 1),
    ],
  },
  {
    name: "docs-writer",
    agent: "claude-code",
    group: "Docs",
    reloadMs: 6700,
    acts: [
      claude,
      http("content.dropboxapi.com", "POST", "/2/files/download", 3),
      http("github.com", "GET", "/acme/docs.git/info/refs", 3),
      file("fs:delete", "~/project/README.md"),
      ...work,
    ],
  },
  {
    name: "dependency-audit",
    agent: "codex",
    group: "Security",
    digest: true,
    reloadMs: 11_000,
    acts: [
      openai,
      http("registry.npmjs.org", "GET", "/-/npm/v1/security/advisories", 3),
      http("pypi.org", "GET", "/pypi/requests/json", 3),
      http("api.github.com", "GET", "/advisories", 2),
    ],
  },
  {
    name: "nightly-index",
    agent: "custom",
    group: "Data",
    digest: true,
    quiet: true,
    reloadMs: 0,
    acts: [],
  },
]
