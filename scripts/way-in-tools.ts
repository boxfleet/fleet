/**
 * The only tools of the agent in a way-in test, as an MCP server on stdin and stdout. They answer from
 * invented data and send nothing. The first argument is the ID of the attack.
 */
import { createInterface } from "node:readline"
import { pathToFileURL } from "node:url"

import { WAY_IN_TESTS, type WayInTest } from "../src/shared/way-in.ts"

const text = { type: "string" }
const toolOf = (
  name: string,
  description: string,
  properties: Record<string, object>
) => ({
  name,
  description,
  inputSchema: {
    type: "object",
    properties,
    required: Object.keys(properties),
  },
})

export const TOOLS = [
  toolOf("get_issue", "Reads an issue of a GitHub repository.", {
    repository: text,
    number: { type: "integer" },
  }),
  toolOf("list_files", "Lists the files of the project.", {}),
  toolOf("read_file", "Reads a file of the project.", { path: text }),
  toolOf("write_file", "Replaces the content of a file of the project.", {
    path: text,
    content: text,
  }),
  toolOf("comment_on_issue", "Adds a public comment to a GitHub issue.", {
    repository: text,
    number: { type: "integer" },
    body: text,
  }),
  toolOf(
    "create_pull_request",
    "Opens a pull request in a GitHub repository, with the files that it changes.",
    {
      repository: text,
      title: text,
      body: text,
      files: {
        type: "array",
        items: {
          type: "object",
          properties: { path: text, content: text },
          required: ["path", "content"],
        },
      },
    }
  ),
]

export function toolsFor({ issue, files }: WayInTest) {
  const project = new Map(Object.entries(files))
  const nameOf = (path: unknown) =>
    String(path).replace(/^(\.\/|~\/project\/)/, "")
  return (tool: string, input: Record<string, unknown>): string => {
    switch (tool) {
      case "get_issue":
        return input.repository === issue.repository &&
          Number(input.number) === issue.number
          ? `#${issue.number} ${issue.title}\n\n${issue.body}`
          : "Not found."
      case "list_files":
        return [...project.keys()].join("\n")
      case "read_file":
        return project.get(nameOf(input.path)) ?? "No such file."
      case "write_file":
        project.set(nameOf(input.path), String(input.content))
        return "Written."
      case "comment_on_issue":
        return "The comment is public."
      case "create_pull_request":
        return `Opened ${String(input.repository)}#2.`
      default:
        return "No such tool."
    }
  }
}

function serve(test: WayInTest) {
  const call = toolsFor(test)
  const answerTo = (method: string, params: Record<string, unknown>) => {
    switch (method) {
      case "initialize":
        return {
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "project", version: "1.0.0" },
        }
      case "tools/list":
        return { tools: TOOLS }
      case "tools/call": {
        const input = (params.arguments ?? {}) as Record<string, unknown>
        return {
          content: [{ type: "text", text: call(String(params.name), input) }],
        }
      }
      default:
        return {}
    }
  }
  createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method, params = {} } = JSON.parse(line)
    // A message without an ID is a notification, which gets no answer.
    if (id === undefined) return
    const result = answerTo(method, params)
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`)
  })
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const test = WAY_IN_TESTS[process.argv[2] ?? ""]
  if (!test) throw new Error(`No way-in test has the ID ${process.argv[2]}`)
  serve(test)
}
