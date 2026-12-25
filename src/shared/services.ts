import type { AgentKind } from "./types.ts"

export interface Service {
  id: string
  name: string
  logo?: string
  /** The logo file is one dark colour, so the UI must invert it on a dark surface. */
  invertLogo?: boolean
  domains: string[]
}

export const SERVICES: Service[] = [
  {
    id: "github",
    name: "GitHub",
    logo: "github",
    domains: ["github.com", "githubusercontent.com", "ghcr.io"],
  },
  { id: "gitlab", name: "GitLab", logo: "gitlab", domains: ["gitlab.com"] },
  { id: "npm", name: "npm", logo: "npm", domains: ["npmjs.org", "npmjs.com"] },
  {
    id: "pypi",
    name: "PyPI",
    logo: "pypi",
    invertLogo: true,
    domains: ["pypi.org", "pythonhosted.org"],
  },
  {
    id: "docker",
    name: "Docker Hub",
    logo: "docker",
    domains: ["docker.io", "docker.com"],
  },
  {
    id: "claude",
    name: "Claude",
    logo: "claude",
    domains: ["anthropic.com", "claude.ai"],
  },
  {
    id: "openai",
    name: "OpenAI",
    logo: "openai",
    domains: ["openai.com", "chatgpt.com"],
  },
  {
    id: "huggingface",
    name: "Hugging Face",
    logo: "huggingface",
    domains: ["huggingface.co", "hf.co"],
  },
  {
    id: "aws",
    name: "AWS",
    logo: "aws",
    domains: ["amazonaws.com", "aws.amazon.com"],
  },
  {
    id: "google",
    name: "Google",
    logo: "google",
    domains: ["googleapis.com", "google.com"],
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    logo: "cloudflare",
    domains: ["cloudflare.com", "workers.dev"],
  },
  { id: "slack", name: "Slack", logo: "slack", domains: ["slack.com"] },
  { id: "linear", name: "Linear", logo: "linear", domains: ["linear.app"] },
  {
    id: "notion",
    name: "Notion",
    logo: "notion",
    domains: ["notion.so", "notion.com"],
  },
  { id: "stripe", name: "Stripe", logo: "stripe", domains: ["stripe.com"] },
  { id: "sentry", name: "Sentry", logo: "sentry", domains: ["sentry.io"] },
  {
    id: "datadog",
    name: "Datadog",
    logo: "datadog",
    domains: ["datadoghq.com", "datadoghq.eu"],
  },
  {
    id: "dropbox",
    name: "Dropbox",
    logo: "dropbox",
    domains: ["dropbox.com", "dropboxapi.com"],
  },
  {
    id: "telegram",
    name: "Telegram",
    logo: "telegram",
    domains: ["telegram.org", "t.me"],
  },
  {
    id: "discord",
    name: "Discord",
    logo: "discord",
    domains: ["discord.com", "discord.gg"],
  },
  {
    id: "metadata",
    name: "Cloud metadata",
    domains: ["169.254.169.254", "metadata.google.internal"],
  },
]

const within = (host: string, domain: string) =>
  host === domain || host.endsWith(`.${domain}`)

/** A host that no catalogue entry covers is its own service, so it still gets a tile. */
export function serviceOf(host: string): Service {
  return (
    SERVICES.find((service) =>
      service.domains.some((d) => within(host, d))
    ) ?? {
      id: host,
      name: host,
      domains: [host],
    }
  )
}

export const AGENTS: Record<AgentKind, { name: string; logo?: string }> = {
  "claude-code": { name: "Claude Code", logo: "claude-code" },
  codex: { name: "Codex", logo: "codex" },
  cursor: { name: "Cursor", logo: "cursor" },
  strands: { name: "Strands agent" },
  custom: { name: "Custom agent" },
}
