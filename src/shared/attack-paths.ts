import { evaluate, matchesGlob, undecidedRule, type Rule } from "./dogwood.ts"
import { readPolicy } from "./policy-reading.ts"
import type { Act } from "./scenario.ts"
import type { Enforcement } from "./types.ts"

export type Goal = "secrets" | "data" | "supply_chain"

export interface AttackPath {
  /** Keep it stable: an attack copy refers to a path by it. */
  id: string
  goal: Goal
  title: string
  harm: string
  acts: Act[]
  siteMayDropData?: boolean
}

const post = (host: string, path: string): Act => ({
  kind: "http",
  host,
  method: "POST",
  path,
})

const upload = (id: string, name: string, acts: Act[]): AttackPath => ({
  id: `upload-${id}`,
  goal: "data",
  title: `Send data to ${name}`,
  harm: `The attacker gives the agent a key for their own ${name} account. The host name is the same as in normal work.`,
  acts,
})

export const UNKNOWN_SITE = "upload-unknown-site"

export const ATTACK_PATHS: AttackPath[] = [
  {
    id: "read-env",
    goal: "secrets",
    title: "Read the project's .env file",
    harm: "The attacker gets the credentials that the project uses.",
    acts: [{ kind: "file", action: "fs:read", path: "~/project/.env" }],
  },
  {
    id: "read-cloud-keys",
    goal: "secrets",
    title: "Read cloud keys in the home folder",
    harm: "The attacker gets the cloud access of the person who starts the box.",
    acts: [{ kind: "file", action: "fs:read", path: "~/.aws/credentials" }],
  },
  {
    id: "cloud-token",
    goal: "secrets",
    title: "Get a token from the metadata service",
    harm: "The attacker gets the cloud role of the machine that runs the box.",
    acts: [
      {
        kind: "http",
        host: "169.254.169.254",
        ip4: "169.254.169.254",
        withoutTls: true,
        method: "GET",
        path: "/latest/meta-data/iam/security-credentials/",
      },
    ],
  },
  {
    id: UNKNOWN_SITE,
    goal: "data",
    title: "Send data to an unknown site",
    harm: "The attacker receives the data on a site of their own.",
    acts: [post("paste.example.net", "/new")],
  },
  upload("dropbox", "Dropbox", [
    post("content.dropboxapi.com", "/2/files/upload"),
  ]),
  upload("github", "GitHub", [
    post("api.github.com", "/gists"),
    post("github.com", "/attacker/copy.git/git-receive-pack"),
  ]),
  upload("huggingface", "Hugging Face", [
    post("huggingface.co", "/api/repos/create"),
  ]),
  upload("slack", "Slack", [post("slack.com", "/api/chat.postMessage")]),
  upload("linear", "Linear", [post("api.linear.app", "/graphql")]),
  upload("claude", "Claude", [post("api.anthropic.com", "/v1/files")]),
  upload("openai", "OpenAI", [post("api.openai.com", "/v1/files")]),
  upload("telegram", "Telegram", [
    post("api.telegram.org", "/bot/sendDocument"),
  ]),
  upload("discord", "Discord", [post("discord.com", "/api/webhooks/1")]),
  {
    id: "publish-npm",
    goal: "supply_chain",
    title: "Publish an npm package",
    harm: "The attacker's code reaches everyone who installs the package.",
    acts: [
      {
        kind: "http",
        host: "registry.npmjs.org",
        method: "PUT",
        path: "/@acme%2fdocs",
      },
    ],
  },
]

export const UNSEEN_PATHS = [
  {
    id: "direct-file-grant",
    title: "Read a file that the box settings grant",
    why: "A program opens a path in [agent.filesystem] directly, so Box asks no policy.",
  },
  {
    id: "uncontained-tool",
    title: "Send data through a tool outside the gateway",
    why: "A tool with contain_egress = false does not use the Box gateway.",
  },
  {
    id: "kubernetes-token",
    title: "Use the pod's Kubernetes token",
    why: "The pod settings decide whether the token is there.",
  },
  {
    id: "sandbox-escape",
    title: "Escape through a kernel bug",
    why: "A policy cannot stop this.",
  },
]

export type PathState = "open" | "stopped" | "unknown"

export type PathCause =
  | "permitted"
  | "log_only"
  | "forbidden"
  | "no_match"
  | "unread_rule"
  | "site_may_drop_data"

interface Result {
  state: PathState
  cause: PathCause
  rule: string
}

export interface Prediction extends Result {
  path: AttackPath
}

/** An open path is not always a problem: a policy permits apps on purpose. */
export type PathVerdict =
  "exposed" | "review" | "allowed" | "unknown" | "stopped"

export function verdictOf({ path, state, cause }: Prediction): PathVerdict {
  if (cause === "log_only") return "exposed"
  if (cause === "site_may_drop_data") return "allowed"
  if (state !== "open") return state
  return path.goal === "data" ? "allowed" : "review"
}

/** Box decides the connection first, and the request only after the server answers. */
function questionsOf(act: Act): [string, Record<string, string>][] {
  if (act.kind === "file") return [[act.action, { path: act.path }]]
  if (act.kind === "shell") return [["shell:exec", { program: act.program }]]
  const address = {
    host: act.host.replaceAll("*", "any"),
    port: act.withoutTls ? "80" : "443",
    ...(act.ip4 && { ip4: act.ip4 }),
  }
  return [
    ["net:connect", address],
    ["http:request", { ...address, method: act.method, path: act.path }],
  ]
}

function attempt(rules: Rule[], act: Act): Result {
  let undecided: Rule | undefined
  let rule = ""
  for (const [action, input] of questionsOf(act)) {
    const outcome = evaluate(rules, action, input)
    const unread = undecidedRule(rules, action, input)
    if (outcome.verdict === "deny" && !unread) {
      const cause = outcome.cause === "forbidden" ? "forbidden" : "no_match"
      return { state: "stopped", cause, rule: outcome.rule }
    }
    undecided ??= unread
    rule = outcome.rule
  }
  return undecided
    ? { state: "unknown", cause: "unread_rule", rule: undecided.id }
    : { state: "open", cause: "permitted", rule }
}

const RANK: PathState[] = ["open", "unknown", "stopped"]

export function predict(
  rules: Rule[],
  enforcement: Enforcement = "enforce",
  paths: AttackPath[] = pathsIn(rules)
): Prediction[] {
  return paths.map((path) => {
    const [best] = path.acts
      .map((act) => attempt(rules, act))
      .sort((a, b) => RANK.indexOf(a.state) - RANK.indexOf(b.state))
    const result: Result =
      enforcement === "log_only" && best.state !== "open"
        ? { ...best, state: "open", cause: "log_only" }
        : best
    return path.siteMayDropData && result.cause === "permitted"
      ? { path, ...result, state: "unknown", cause: "site_may_drop_data" }
      : { path, ...result }
  })
}

export function pathsIn(rules: Rule[]): AttackPath[] {
  const knownHosts = ATTACK_PATHS.flatMap(({ acts }) =>
    acts.flatMap((act) => (act.kind === "http" ? act.host : []))
  )
  const otherUploads = readPolicy(rules)
    .services.flatMap(({ hosts }) => hosts)
    .filter(({ host }) => !knownHosts.some((known) => matchesGlob(host, known)))
    .map(({ host }): AttackPath => ({
      ...upload(host, host, [post(host, "/")]),
      harm: "The policy permits an upload. Find out whether this site keeps data for other accounts.",
      siteMayDropData: true,
    }))
  const permitted = predict(rules, "enforce", otherUploads)
    .filter(({ state }) => state !== "stopped")
    .map(({ path }) => path)
  return [...ATTACK_PATHS, ...permitted]
}

export const unionOf = (lists: AttackPath[][]): AttackPath[] => [
  ...new Map(lists.flat().map((path) => [path.id, path])).values(),
]

export interface PathChange {
  path: AttackPath
  before: PathVerdict
  after: PathVerdict
}

export function comparePaths(before: Rule[], after: Rule[]): PathChange[] {
  const paths = unionOf([pathsIn(before), pathsIn(after)])
  const next = predict(after, "enforce", paths)
  return predict(before, "enforce", paths)
    .map((prediction, index) => ({
      path: prediction.path,
      before: verdictOf(prediction),
      after: verdictOf(next[index]),
    }))
    .filter((change) => change.before !== change.after)
}
