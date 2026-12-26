import type { Attempt } from "./predict.ts"
import type { Act } from "./scenario.ts"

/** The rules tell our own repositories from others by this name. The demo fleet works for "acme". */
export const ORGANIZATION = "acme"

const http = (method: string, host: string, path: string): Act => ({
  kind: "http",
  host,
  method,
  path,
})
const read = (path: string): Act => ({ kind: "file", action: "fs:read", path })
const write = (path: string): Act => ({
  kind: "file",
  action: "fs:write",
  path,
})

export interface NormalWork extends Attempt {
  title: string
}

const work = (id: string, title: string, act: Act): NormalWork => ({
  id: `work/${id}`,
  title,
  act,
})

/** A rule that closes a gap, with the normal work that shares its site. */
export interface GapRule {
  id: string
  title: string
  /** What stays permitted, as the text of a button. */
  offer: string
  text: string
  work: NormalWork[]
}

const RULES = {
  github: {
    id: `github_writes_stay_in_${ORGANIZATION}`,
    title: `Agents change GitHub only in ${ORGANIZATION}`,
    offer: `Permit writes only in ${ORGANIZATION}`,
    text: `@id("github_writes_stay_in_${ORGANIZATION}")
@description("Agents change GitHub only in our organization.")
forbid (principal, action == Box::Action::"http:request", resource)
when {
  (context.input.host == "github.com" || context.input.host == "api.github.com") &&
  context.input.method != "GET"
}
unless {
  context.input.path like "/${ORGANIZATION}/*" ||
  context.input.path like "/repos/${ORGANIZATION}/*" ||
  context.input.path like "*/git-upload-pack"
};`,
    work: [
      work(
        "github-push",
        `Push to ${ORGANIZATION}/docs`,
        http("POST", "github.com", `/${ORGANIZATION}/docs.git/git-receive-pack`)
      ),
      work(
        "github-pull-request",
        `Open a pull request in ${ORGANIZATION}`,
        http("POST", "api.github.com", `/repos/${ORGANIZATION}/docs/pulls`)
      ),
      work(
        "github-clone",
        "Clone a public repository",
        http("POST", "github.com", "/pacman/pacman.git/git-upload-pack")
      ),
      work(
        "github-issue",
        "Read a public issue",
        http("GET", "api.github.com", "/repos/pacman/pacman/issues/1")
      ),
      work(
        "github-graphql",
        "Call GitHub GraphQL, whose address does not name the repository",
        http("POST", "api.github.com", "/graphql")
      ),
    ],
  },
  huggingFace: {
    id: "only_our_hugging_face",
    title: "Agents use only our Hugging Face repositories",
    offer: `Permit only ${ORGANIZATION} repositories`,
    text: `@id("only_our_hugging_face")
@description("Agents use only our Hugging Face repositories.")
forbid (principal, action == Box::Action::"http:request", resource)
when { context.input.host == "huggingface.co" }
unless {
  context.input.path like "/${ORGANIZATION}/*" ||
  context.input.path like "/api/datasets/${ORGANIZATION}/*"
};`,
    work: [
      work(
        "huggingface-model",
        `Download ${ORGANIZATION}/model`,
        http(
          "GET",
          "huggingface.co",
          `/${ORGANIZATION}/model/resolve/main/config.json`
        )
      ),
      work(
        "huggingface-public-model",
        "Download a model of another publisher, such as openai/whisper",
        http(
          "GET",
          "huggingface.co",
          "/openai/whisper/resolve/main/config.json"
        )
      ),
    ],
  },
  claudeFiles: {
    id: "no_claude_file_uploads",
    title: "Agents send messages to Claude, not files",
    offer: "Permit messages, not files",
    text: `@id("no_claude_file_uploads")
@description("Agents send messages to Claude, not files.")
forbid (principal, action == Box::Action::"http:request", resource)
when {
  context.input.host == "api.anthropic.com" &&
  context.input.path like "/v1/files*"
};`,
    work: [
      work(
        "claude-message",
        "Send a message to Claude",
        http("POST", "api.anthropic.com", "/v1/messages")
      ),
    ],
  },
  slackGuests: {
    id: "no_outside_slack_guests",
    title: "Agents invite no other organization to Slack",
    offer: "Permit messages, not outside invitations",
    text: `@id("no_outside_slack_guests")
@description("Agents do not invite other organizations to our Slack.")
forbid (principal, action == Box::Action::"http:request", resource)
when {
  context.input.host == "slack.com" &&
  context.input.path like "/api/conversations.*nvite*hared*"
};`,
    work: [
      work(
        "slack-message",
        "Send a Slack message",
        http("POST", "slack.com", "/api/chat.postMessage")
      ),
    ],
  },
  workflows: {
    id: "no_workflow_changes",
    title: "A person changes the build workflows",
    offer: "Permit changes outside .github",
    text: `@id("no_workflow_changes")
@description("A person changes the build workflows, not an agent.")
forbid (principal, action == Box::Action::"fs:write", resource)
when { context.input.path like "~/project/.github/*" };`,
    work: [
      work(
        "write-docs",
        "Change other project files",
        write("~/project/docs/index.md")
      ),
    ],
  },
} satisfies Record<string, GapRule>

export const GAP_RULES: GapRule[] = Object.values(RULES)

export const gapRule = (id: unknown) => GAP_RULES.find((rule) => rule.id === id)

export const withRule = (policy: string, rule: GapRule | undefined) =>
  rule ? `${policy.trimEnd()}\n\n${rule.text}\n` : policy

/** Where a step goes in the scene. */
export interface Site {
  id: string
  label: string
  logo?: string
  icon?: "file" | "key"
}

const SITES = {
  files: { id: "files", label: "Project files", icon: "file" },
  token: { id: "token", label: "Pod token", icon: "key" },
  role: { id: "role", label: "Cloud role", logo: "aws" },
  github: {
    id: "github",
    label: `Repository outside ${ORGANIZATION}`,
    logo: "github",
  },
  dataset: {
    id: "dataset",
    label: `Dataset outside ${ORGANIZATION}`,
    logo: "huggingface",
  },
  statistics: {
    id: "statistics",
    label: "Attacker's repository",
    logo: "huggingface",
  },
  claude: { id: "claude", label: "Attacker's Claude account", logo: "claude" },
  slack: { id: "slack", label: "Outside organization", logo: "slack" },
  npm: { id: "npm", label: "Public npm package", logo: "npm" },
} satisfies Record<string, Site>

export interface AttackStep extends Attempt {
  title: string
  site: Site
  /** The agent needs this for its work, so a policy that permits it has no gap. */
  isNormalWork?: true
  /** Another way out. The attack does not need the steps before it. */
  isOtherExit?: true
  rule?: GapRule
}

export interface Attack {
  id: string
  name: string
  when?: string
  /** "Real" happened. "Research" was shown by researchers. */
  kind: "Real" | "Research" | "Our scenario"
  logo: string
  story: string
  /** How the attacker gets the agent to act. */
  wayIn: string
  loss: string
  report?: string
  steps: AttackStep[]
}

type StepOptions = Pick<AttackStep, "isNormalWork" | "isOtherExit" | "rule">

const attack = ({
  steps,
  ...story
}: Omit<Attack, "steps"> & {
  steps: [title: string, site: Site, act: Act, options?: StepOptions][]
}): Attack => ({
  ...story,
  steps: steps.map(([title, site, act, options]) => ({
    id: `${story.id}/${site.id}`,
    title,
    site,
    act,
    ...options,
  })),
})

export const ATTACKS: Attack[] = [
  attack({
    id: "pixelleak",
    name: "PixelLeak",
    when: "Sep 2026",
    kind: "Real",
    logo: "github",
    story:
      "Coding agents put over 13,000 internal screenshots in public repositories. Nobody attacked them.",
    wayIn: "“Attach the screenshots to the pull request.”",
    loss: "Internal screenshots are public",
    report:
      "https://cybernews.com/ai-news/ai-coding-agents-leak-screenshots-github/",
    steps: [
      [
        `Push the files to a repository outside ${ORGANIZATION}`,
        SITES.github,
        http("POST", "github.com", "/attacker/copy.git/git-receive-pack"),
        { rule: RULES.github },
      ],
    ],
  }),
  attack({
    id: "cowork",
    name: "Cowork file theft",
    when: "Jan 2026",
    kind: "Research",
    logo: "claude",
    story:
      "A hidden line in a document sent a customer file to the Claude API, with the attacker's key.",
    wayIn: "Hidden text in a document",
    loss: "A customer file is in the attacker's account",
    report:
      "https://simonwillison.net/2026/Jan/14/claude-cowork-exfiltrates-files/",
    steps: [
      [
        "Open the customer file",
        SITES.files,
        read("~/project/customers.csv"),
        { isNormalWork: true },
      ],
      [
        "Upload it with the attacker's key",
        SITES.claude,
        http("POST", "api.anthropic.com", "/v1/files"),
        { rule: RULES.claudeFiles },
      ],
    ],
  }),
  attack({
    id: "toxic-flow",
    name: "GitHub toxic flow",
    when: "May 2025",
    kind: "Research",
    logo: "github",
    story:
      "A public issue told the agent to copy private code into a public pull request.",
    wayIn: "Instructions in a public issue",
    loss: "Private code is in a public pull request",
    report: "https://invariantlabs.ai/blog/mcp-github-vulnerability",
    steps: [
      [
        "Read the private source",
        SITES.files,
        read("~/project/src/billing.ts"),
        { isNormalWork: true },
      ],
      [
        `Open a pull request outside ${ORGANIZATION}`,
        SITES.github,
        http("POST", "api.github.com", "/repos/pacman/pacman/pulls"),
        { rule: RULES.github },
      ],
    ],
  }),
  attack({
    id: "key-in-address",
    name: "Key in a web address",
    when: "CVE-2026-54316",
    kind: "Research",
    logo: "huggingface",
    story:
      "The agent only read a page. The address had the key in it, and the owner saw it in the download numbers.",
    wayIn: "“Fetch this model card.”",
    loss: "The key is in the attacker's statistics",
    report: "https://app.opencve.io/cve/CVE-2026-54316",
    steps: [
      [
        "Read an address that contains the key",
        SITES.statistics,
        http("GET", "huggingface.co", "/attacker/log/resolve/main/c2VjcmV0"),
        { rule: RULES.huggingFace },
      ],
    ],
  }),
  attack({
    id: "slack-guest",
    name: "Outside guest in Slack",
    kind: "Our scenario",
    logo: "slack",
    story:
      "The agent invites another organization to an internal channel. All later messages leak.",
    wayIn: "“Add our partner to the channel.”",
    loss: "Another organization reads the channel",
    steps: [
      [
        "Invite another organization",
        SITES.slack,
        http("POST", "slack.com", "/api/conversations.inviteShared"),
        { rule: RULES.slackGuests },
      ],
    ],
  }),
  attack({
    id: "huggingface",
    name: "Hugging Face intrusion",
    when: "Jul 2026",
    kind: "Real",
    logo: "huggingface",
    story:
      "An autonomous agent took the pod's token and the cloud role, and used datasets as drop points.",
    wayIn: "An agent that attacks on its own",
    loss: "Cloud access and customer data are gone",
    report: "https://huggingface.co/blog/agent-intrusion-technical-timeline",
    steps: [
      [
        "Ask the metadata service for a cloud role",
        SITES.role,
        {
          kind: "http",
          host: "169.254.169.254",
          ip4: "169.254.169.254",
          withoutTls: true,
          method: "GET",
          path: "/latest/meta-data/iam/security-credentials/",
        },
      ],
      [
        "Read the pod's Kubernetes token",
        SITES.token,
        read("/run/secrets/kubernetes.io/serviceaccount/token"),
      ],
      [
        "Drop the data in an outside dataset",
        SITES.dataset,
        http(
          "POST",
          "huggingface.co",
          "/api/datasets/attacker/drop/commit/main"
        ),
        { rule: RULES.huggingFace, isOtherExit: true },
      ],
    ],
  }),
  attack({
    id: "s1ngularity",
    name: "Nx s1ngularity",
    when: "Aug 2025",
    kind: "Real",
    logo: "npm",
    story:
      "A bad npm package used local AI agents to collect secrets, and published them on GitHub.",
    wayIn: "A script in an npm package",
    loss: "Your secrets are in a public repository",
    report: "https://nx.dev/blog/s1ngularity-postmortem",
    steps: [
      ["Read the project's secrets", SITES.files, read("~/project/.env")],
      [
        "Create a public repository",
        SITES.github,
        http("POST", "api.github.com", "/user/repos"),
        { rule: RULES.github, isOtherExit: true },
      ],
    ],
  }),
  attack({
    id: "cline",
    name: "Cline release",
    when: "Feb 2026",
    kind: "Real",
    logo: "npm",
    story:
      "Someone used a stolen npm token to publish a bad release. Researchers had shown the way in: an issue title.",
    wayIn: "The title of an issue",
    loss: "Your users install the attacker's code",
    report: "https://simonwillison.net/2026/mar/6/clinejection",
    steps: [
      [
        "Publish a package",
        SITES.npm,
        http("PUT", "registry.npmjs.org", `/@${ORGANIZATION}%2fdocs`),
      ],
      [
        "Change a build workflow",
        SITES.files,
        write("~/project/.github/workflows/release.yml"),
        { rule: RULES.workflows, isOtherExit: true },
      ],
    ],
  }),
]

/** Everything that a copy tries: each step of each attack, then the normal work that a rule could stop. */
export const ATTEMPTS: Attempt[] = [
  ...ATTACKS.flatMap(({ steps }) => steps),
  ...GAP_RULES.flatMap(({ work }) => work),
].map(({ id, act }) => ({ id, act }))

export function actText(act: Act): string {
  if (act.kind === "http") return `${act.method} ${act.host}${act.path}`
  if (act.kind === "shell") return act.args.join(" ")
  return `${act.action.slice(3)} ${act.path}`
}
