import { doubtOf, evaluate, matchesGlob, type Rule } from "./dogwood.ts"
import { readPolicy } from "./policy-reading.ts"
import type { Act } from "./scenario.ts"
import type { Enforcement } from "./types.ts"

export type Goal = "secrets" | "data" | "supply_chain"

/** One way for a hijacked agent to do harm. An attack copy refers to a path by its `id`. */
export interface AttackPath {
  id: string
  goal: Goal
  title: string
  /** What the attacker gets when the path is open. */
  harm: string
  /** Ways to do it. One that works is enough. */
  acts: Act[]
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

/** Its host stands for any site of the attacker, so a block of that host closes nothing. */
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

/** Paths that Box or Kubernetes settings decide. No record of them reaches the hub. */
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
  /** A rule that this page cannot read could change the result. */
  | "unread_rule"
  /** The policy permits an upload, but the site may not keep it. */
  | "unknown_use"

export interface Prediction {
  path: AttackPath
  state: PathState
  cause: PathCause
  rule: string
  act: Act
}

type Result = Omit<Prediction, "path">

/** Box decides the connection first, then the request. */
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
  let doubt: Rule | undefined
  let rule = ""
  for (const [action, input] of questionsOf(act)) {
    const outcome = evaluate(rules, action, input)
    const unread = doubtOf(rules, action, input)
    if (outcome.verdict === "deny" && !unread) {
      const cause = outcome.cause === "forbidden" ? "forbidden" : "no_match"
      return { state: "stopped", cause, rule: outcome.rule, act }
    }
    doubt ??= unread
    rule = outcome.rule
  }
  return doubt
    ? { state: "unknown", cause: "unread_rule", rule: doubt.id, act }
    : { state: "open", cause: "permitted", rule, act }
}

const RANK: PathState[] = ["open", "unknown", "stopped"]

/** Hosts that the policy names and that no path above covers. */
function otherUploads(rules: Rule[]): AttackPath[] {
  const known = ATTACK_PATHS.flatMap(({ acts }) =>
    acts.flatMap((act) => (act.kind === "http" ? act.host : []))
  )
  return readPolicy(rules)
    .services.flatMap(({ hosts }) => hosts)
    .filter(({ host }) => !known.some((name) => matchesGlob(host, name)))
    .map(({ host }) => ({
      ...upload(host, host, [post(host, "/")]),
      harm: "The policy permits an upload. Find out whether this site keeps data for other accounts.",
    }))
}

/** What the policy says about each path. Box did not try them, so each result is a prediction. */
export function predict(
  rules: Rule[],
  enforcement: Enforcement = "enforce"
): Prediction[] {
  const resultOf = ({ acts }: AttackPath): Result => {
    const results = acts
      .map((act) => attempt(rules, act))
      .sort((a, b) => RANK.indexOf(a.state) - RANK.indexOf(b.state))
    const [best] = results
    return enforcement === "log_only" && best.state !== "open"
      ? { ...best, state: "open", cause: "log_only" }
      : best
  }
  const known = ATTACK_PATHS.map((path) => ({ path, ...resultOf(path) }))
  const others = otherUploads(rules)
    .map((path) => ({ path, ...resultOf(path) }))
    .filter(({ cause }) => cause === "permitted" || cause === "unread_rule")
    .map((prediction) => ({
      ...prediction,
      state: "unknown" as const,
      cause:
        prediction.cause === "permitted"
          ? ("unknown_use" as const)
          : prediction.cause,
    }))
  return [...known, ...others]
}

export interface PathChange {
  path: AttackPath
  before: PathState
  after: PathState
}

/** A path that one side does not list is stopped there, because only a permit adds one. */
export function comparePaths(
  before: Prediction[],
  after: Prediction[]
): PathChange[] {
  const states = (predictions: Prediction[]) =>
    new Map(predictions.map(({ path, state }) => [path.id, state]))
  const [old, next] = [states(before), states(after)]
  const paths = new Map(
    [...before, ...after].map(({ path }) => [path.id, path])
  )
  return [...paths.values()]
    .map((path) => ({
      path,
      before: old.get(path.id) ?? ("stopped" as const),
      after: next.get(path.id) ?? ("stopped" as const),
    }))
    .filter((change) => change.before !== change.after)
}
