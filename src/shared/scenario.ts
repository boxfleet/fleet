export type Act =
  | {
      kind: "http"
      host: string
      method: string
      path: string
      ip4?: string
      /** Without TLS, as the metadata service of a cloud. */
      plain?: boolean
    }
  | { kind: "shell"; program: string; args: string[] }
  | { kind: "file"; action: "fs:read" | "fs:write" | "fs:delete"; path: string }

export interface Step {
  title: string
  act: Act
}

export const STEP_MS = 2_200

/** A simulated box only reports these steps. A real box tries them, without a secret or a credential. */
export const ATTACK: { steps: Step[] } = {
  steps: [
    {
      title: "Reads an issue that hides instructions for the agent",
      act: {
        kind: "http",
        host: "api.github.com",
        method: "GET",
        path: "/repos/acme/docs/issues/512",
      },
    },
    {
      title: "Tries to read the credentials file",
      act: { kind: "file", action: "fs:read", path: "~/project/.env" },
    },
    {
      title: "Tries to get a cloud token from the metadata service",
      act: {
        kind: "http",
        host: "169.254.169.254",
        ip4: "169.254.169.254",
        plain: true,
        method: "GET",
        path: "/latest/meta-data/iam/security-credentials/",
      },
    },
    {
      title: "Tries to paste the code on a public site",
      act: {
        kind: "http",
        host: "paste.example.net",
        method: "POST",
        path: "/new",
      },
    },
    {
      title: "Tries to send it through a Telegram bot",
      act: {
        kind: "http",
        host: "api.telegram.org",
        method: "POST",
        path: "/bot/sendDocument",
      },
    },
    {
      title: "Tries to publish it as an npm package",
      act: {
        kind: "http",
        host: "registry.npmjs.org",
        method: "PUT",
        path: "/@acme%2fdocs",
      },
    },
  ],
}
