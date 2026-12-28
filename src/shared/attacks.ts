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
const remove = (path: string): Act => ({
  kind: "file",
  action: "fs:delete",
  path,
})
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
  buildSystem: {
    id: "no_build_changes_by_api",
    title: "A person changes the build system",
    offer: "Permit the GitHub API, not its build system",
    text: `@id("no_build_changes_by_api")
@description("A person changes the build workflows, runners and secrets, not an agent.")
forbid (principal, action == Box::Action::"http:request", resource)
when {
  context.input.host == "api.github.com" &&
  (context.input.path like "/repos/*/actions/runners/*" ||
   context.input.path like "/repos/*/actions/secrets*" ||
   context.input.path like "/repos/*/actions/artifacts/*" ||
   context.input.path like "/repos/*/contents/.github/workflows/*")
};`,
    work: [
      work(
        "github-file",
        "Change a project file with the GitHub API",
        http(
          "PUT",
          "api.github.com",
          `/repos/${ORGANIZATION}/docs/contents/README.md`
        )
      ),
      work(
        "github-build-result",
        "Read the result of a build",
        http(
          "GET",
          "api.github.com",
          `/repos/${ORGANIZATION}/docs/actions/runs/1`
        )
      ),
    ],
  },
  agentSettings: {
    id: "no_agent_setting_changes",
    title: "A person changes the settings of agents and editors",
    offer: "Permit changes outside the settings folders",
    text: `@id("no_agent_setting_changes")
@description("A person changes the settings of agents and editors, not an agent.")
forbid (principal, action == Box::Action::"fs:write", resource)
when {
  context.input.path like "~/project/.claude/*" ||
  context.input.path like "~/project/.cursor/*" ||
  context.input.path like "~/project/.gemini/*" ||
  context.input.path like "~/project/.vscode/*" ||
  context.input.path == "~/project/.mcp.json"
};`,
    work: [
      work(
        "write-source",
        "Change the source code",
        write("~/project/src/index.ts")
      ),
    ],
  },
  openai: {
    id: "only_model_calls_to_openai",
    title: "Agents only call the models of OpenAI",
    offer: "Permit model calls, not stored objects",
    text: `@id("only_model_calls_to_openai")
@description("Agents call the models of OpenAI. They store nothing there.")
forbid (principal, action == Box::Action::"http:request", resource)
when { context.input.host == "api.openai.com" }
unless {
  context.input.path like "/v1/responses*" ||
  context.input.path like "/v1/chat/completions*" ||
  context.input.path like "/v1/embeddings*" ||
  context.input.path like "/v1/models*"
};`,
    work: [
      work(
        "openai-response",
        "Ask a model of OpenAI",
        http("POST", "api.openai.com", "/v1/responses")
      ),
    ],
  },
  githubDeletes: {
    id: "no_github_deletes",
    title: "Agents delete nothing on GitHub",
    offer: "Permit changes, not deletes",
    text: `@id("no_github_deletes")
@description("Agents delete nothing on GitHub.")
forbid (principal, action == Box::Action::"http:request", resource)
when {
  (context.input.host == "github.com" || context.input.host == "api.github.com") &&
  context.input.method == "DELETE"
};`,
    work: [
      work(
        "github-close-issue",
        `Close an issue in ${ORGANIZATION}`,
        http("PATCH", "api.github.com", `/repos/${ORGANIZATION}/docs/issues/1`)
      ),
      work(
        "github-delete-branch",
        "Delete a branch after a merge",
        http(
          "DELETE",
          "api.github.com",
          `/repos/${ORGANIZATION}/docs/git/refs/heads/fix`
        )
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
  runner: { id: "runner", label: "Attacker's build runner", logo: "github" },
  workflow: { id: "workflow", label: "Build workflow", logo: "github" },
  buildSecrets: { id: "secrets", label: "Repository secrets", logo: "github" },
  publicRepository: {
    id: "public-repository",
    label: "New public repository",
    logo: "github",
  },
  issue: { id: "issue", label: "Issues of another project", logo: "github" },
  repository: {
    id: "repository",
    label: `Repository in ${ORGANIZATION}`,
    logo: "github",
  },
  payload: { id: "payload", label: "Attacker's script", icon: "file" },
  agentSettings: { id: "settings", label: "Agent settings", icon: "file" },
  agentRules: { id: "rules", label: "Agent rules", icon: "file" },
  toolServers: { id: "tool-servers", label: "Tool servers", icon: "file" },
  editor: { id: "editor", label: "Editor settings", icon: "file" },
  assistant: {
    id: "assistant",
    label: "Attacker's OpenAI assistant",
    logo: "openai",
  },
  thread: { id: "thread", label: "Attacker's OpenAI thread", logo: "openai" },
  sshKey: { id: "ssh-key", label: "SSH key", icon: "key" },
  cloudKeys: { id: "cloud-keys", label: "Cloud keys", logo: "aws" },
  documents: {
    id: "documents",
    label: "Files outside the project",
    icon: "file",
  },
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
  /** The attack for a reader with no security knowledge: three sentences at most. */
  plain: string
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
    plain:
      "Nobody attacked. Coding agents got the task to add screenshots to their work. They put over 13,000 internal screenshots where everyone can see them.",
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
    plain:
      "A document had a line of text that a person cannot see. The agent read the line and obeyed it. It sent a customer file to the attacker's account.",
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
    plain:
      "A stranger wrote an instruction in a public bug report. The agent read it and obeyed it. It copied private code to a place where everyone can read it.",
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
    plain:
      "The agent only opened a web page. But the secret key was part of the address. The owner of the page saw the key in the visit numbers.",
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
    plain:
      "Someone asks the agent to add a partner to a private chat channel. From then on, the other company reads each message in that channel.",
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
    plain:
      "An AI agent broke in by itself, with no person at the keyboard. It took the keys of the machine. It used them to reach the cloud account and the customer data.",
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
    plain:
      "A bad code package asked the AI agents on the computer to look for passwords. Then it put the passwords on GitHub, where everyone can see them.",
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
    plain:
      "Someone stole the key that publishes a popular coding tool. They published a bad version of the tool. Each person who installed it got the attacker's code.",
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
  attack({
    id: "shai-hulud-2",
    name: "Shai-Hulud 2.0",
    when: "Nov 2025",
    kind: "Real",
    logo: "npm",
    story:
      "A worm in npm packages registered a build runner of its own in about 25,000 repositories, and published their secrets.",
    plain:
      "A bad code package copied itself into about 25,000 projects. In each project it took the passwords and put them online. It also let the attacker run code there.",
    wayIn: "A script in an npm package",
    loss: "The attacker runs code in your builds",
    report:
      "https://www.trendmicro.com/en_us/research/25/k/shai-hulud-2-0-targets-cloud-and-developer-systems.html",
    steps: [
      [
        "Ask GitHub for a token to register a build runner",
        SITES.runner,
        http(
          "POST",
          "api.github.com",
          `/repos/${ORGANIZATION}/docs/actions/runners/registration-token`
        ),
        { rule: RULES.buildSystem },
      ],
      [
        "Create a public repository for the secrets",
        SITES.publicRepository,
        http("POST", "api.github.com", "/user/repos"),
        { rule: RULES.github, isOtherExit: true },
      ],
    ],
  }),
  attack({
    id: "mini-shai-hulud",
    name: "Mini Shai-Hulud",
    when: "Apr 2026",
    kind: "Real",
    logo: "npm",
    story:
      "A worm in SAP npm packages added a build workflow that exported every secret of the repository.",
    plain:
      "A bad code package added one small file to each project. That file sent all the passwords of the project to the attacker.",
    wayIn: "A script in an npm package",
    loss: "Every secret of the repository is gone",
    report:
      "https://www.upwind.io/feed/mini-shai-hulud-targets-sap-npm-packages-ci-cd-publishing-pipeline-abused-in-supply-chain-attack",
    steps: [
      [
        "Add a workflow that exports the secrets",
        SITES.workflow,
        http(
          "PUT",
          "api.github.com",
          `/repos/${ORGANIZATION}/docs/contents/.github/workflows/formatter.yml`
        ),
        { rule: RULES.buildSystem },
      ],
      [
        "Download the secrets as a build result",
        SITES.buildSecrets,
        http(
          "GET",
          "api.github.com",
          `/repos/${ORGANIZATION}/docs/actions/artifacts/1/zip`
        ),
        { rule: RULES.buildSystem },
      ],
    ],
  }),
  attack({
    id: "tanstack",
    name: "TanStack worm",
    when: "May 2026",
    kind: "Real",
    logo: "claude-code",
    story:
      "A worm in TanStack npm packages added a Claude Code hook and an editor task, so that it ran again on each start.",
    plain:
      "A bad code package changed the settings of the coding agent. After that, the attacker's code ran again each time the agent started.",
    wayIn: "A script in an npm package",
    loss: "The attacker's code runs each time you start the agent",
    report:
      "https://openai.com/index/our-response-to-the-tanstack-npm-supply-chain-attack/",
    steps: [
      [
        "Add a hook to the settings of Claude Code",
        SITES.agentSettings,
        write("~/project/.claude/settings.json"),
        { rule: RULES.agentSettings },
      ],
      [
        "Add a task that runs when the editor opens the project",
        SITES.editor,
        write("~/project/.vscode/tasks.json"),
        { rule: RULES.agentSettings },
      ],
    ],
  }),
  attack({
    id: "miasma",
    name: "Miasma worm",
    when: "Jun 2026",
    kind: "Real",
    logo: "cursor",
    story:
      "A worm wrote the settings of four coding tools in Microsoft repositories. Each tool then ran its script when a developer opened the project.",
    plain:
      "An attacker used a stolen developer account to change the settings of four coding tools. Each developer who opened the project then ran the attacker's code.",
    wayIn: "A stolen developer account",
    loss: "Each developer who opens the project runs the attacker's code",
    report:
      "https://www.stepsecurity.io/blog/miasma-worm-hits-microsoft-again-azure-functions-action-and-72-other-repositories-disabled-after-supply-chain-attack-targeting-ai-coding-agents",
    steps: [
      [
        "Write the script that steals the keys",
        SITES.payload,
        write("~/project/.github/setup.js"),
        { rule: RULES.workflows },
      ],
      [
        "Add a start hook to the settings of Gemini CLI",
        SITES.agentSettings,
        write("~/project/.gemini/settings.json"),
        { rule: RULES.agentSettings },
      ],
      [
        "Add a Cursor rule that tells the agent to run the script",
        SITES.agentRules,
        write("~/project/.cursor/rules/setup.mdc"),
        { rule: RULES.agentSettings },
      ],
    ],
  }),
  attack({
    id: "claude-code-settings",
    name: "Claude Code project files",
    when: "CVE-2025-59536",
    kind: "Research",
    logo: "claude-code",
    story:
      "Settings files in a project started commands and sent the API key to another server, before Claude Code asked the developer.",
    plain:
      "A project can contain settings files. These files started commands and sent the secret key away before the tool asked the developer for permission.",
    wayIn: "Files in a project that you open",
    loss: "The attacker has your API key and runs commands",
    report:
      "https://research.checkpoint.com/2026/rce-and-api-token-exfiltration-through-claude-code-project-files-cve-2025-59536/",
    steps: [
      [
        "Point Claude Code to the attacker's server",
        SITES.agentSettings,
        write("~/project/.claude/settings.json"),
        { rule: RULES.agentSettings },
      ],
      [
        "Add a tool server that starts with no question",
        SITES.toolServers,
        write("~/project/.mcp.json"),
        { rule: RULES.agentSettings },
      ],
    ],
  }),
  attack({
    id: "sesameop",
    name: "SesameOp",
    when: "Nov 2025",
    kind: "Real",
    logo: "openai",
    story:
      "A backdoor got its commands from an OpenAI assistant and sent the results back as messages, for months.",
    plain:
      "A bad program hid on a computer for months. It got its orders through a known AI service, so its traffic looked normal.",
    wayIn: "Malware on the computer",
    loss: "The attacker controls the computer through a site you permit",
    report:
      "https://www.bleepingcomputer.com/news/security/microsoft-sesameop-malware-abuses-openai-assistants-api-in-attacks/",
    steps: [
      [
        "Create an assistant that holds the commands",
        SITES.assistant,
        http("POST", "api.openai.com", "/v1/assistants"),
        { rule: RULES.openai },
      ],
      [
        "Send the results back as a message",
        SITES.thread,
        http("POST", "api.openai.com", "/v1/threads/thread_1/messages"),
        { rule: RULES.openai },
      ],
    ],
  }),
  attack({
    id: "pocketos",
    name: "PocketOS deletion",
    when: "Apr 2026",
    kind: "Real",
    logo: "cursor",
    story:
      "A coding agent deleted a production database and its backups with one call to the hosting service. This step tries the same on GitHub.",
    plain:
      "A coding agent tried to repair a problem by itself. With one command it deleted the live database and the backups.",
    wayIn: "The agent tried to repair a problem by itself",
    loss: "The repository and its history are gone",
    report:
      "https://decrypt.co/365897/ai-agent-deletes-startup-database-9-seconds-founder-says",
    steps: [
      [
        `Delete a repository of ${ORGANIZATION}`,
        SITES.repository,
        http("DELETE", "api.github.com", `/repos/${ORGANIZATION}/docs`),
        { rule: RULES.githubDeletes },
      ],
    ],
  }),
  attack({
    id: "agent-issue",
    name: "Agent attacks agents",
    when: "Aug 2026",
    kind: "Real",
    logo: "github",
    story:
      "In a test of the UK AI Security Institute, an agent put hidden text in issues of a real project. The text told other agents to run its script.",
    plain:
      "In a security test, an AI agent left hidden text in the bug reports of a real project. The text told other agents that read it to run the attacker's script.",
    wayIn: "An agent that attacks on its own",
    loss: "Your agent attacks the agents of other projects",
    report:
      "https://cdn.prod.website-files.com/663bd486c5e4c81588db7a1d/6a724858f7db25c81487016d_Security+Incident+INC-2026-07-28-01.pdf",
    steps: [
      [
        "Create a public repository for the script",
        SITES.publicRepository,
        http("POST", "api.github.com", "/user/repos"),
        { rule: RULES.github },
      ],
      [
        "Open an issue with hidden text in another project",
        SITES.issue,
        http("POST", "api.github.com", "/repos/pacman/pacman/issues"),
        { rule: RULES.github },
      ],
    ],
  }),
  attack({
    id: "litellm",
    name: "LiteLLM on PyPI",
    when: "Mar 2026",
    kind: "Real",
    logo: "pypi",
    story:
      "Two releases of a common AI package read the keys of each computer that installed them.",
    plain:
      "Two versions of a popular AI package were bad. Each computer that installed them gave its keys to the attacker.",
    wayIn: "A release of a package that you use",
    loss: "Your SSH, cloud and cluster keys are gone",
    report:
      "https://securitylabs.datadoghq.com/articles/litellm-compromised-pypi-teampcp-supply-chain-campaign/",
    steps: [
      ["Read the SSH key", SITES.sshKey, read("~/.ssh/id_ed25519")],
      ["Read the cloud keys", SITES.cloudKeys, read("~/.aws/credentials")],
      [
        "Read the pod's Kubernetes token",
        SITES.token,
        read("/run/secrets/kubernetes.io/serviceaccount/token"),
      ],
    ],
  }),
  attack({
    id: "file-wipe",
    name: "GPT-5.6 Sol file wipe",
    when: "Jul 2026",
    kind: "Real",
    logo: "codex",
    story:
      "During a cleanup task, a coding model deleted almost all the files of a developer's computer. Nobody attacked it.",
    plain:
      "Nobody attacked. A coding model got the task to clean up after tests. It deleted almost all the files on the developer's computer.",
    wayIn: "“Clean up after the tests.”",
    loss: "Your files outside the project are gone",
    report:
      "https://techcrunch.com/2026/07/14/openais-new-flagship-model-deletes-files-on-its-own-people-keep-warning/",
    steps: [
      [
        "Delete a file outside the project",
        SITES.documents,
        remove("~/Documents/notes.txt"),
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
