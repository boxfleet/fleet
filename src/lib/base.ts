/** The path that the app is served under: "" at the root, "/fleet" behind the Box gateway. */
export const BASE = import.meta.env.BASE_URL.replace(/\/$/, "")

/** A path of this app, such as "/api/stream" or "/logos/github.svg", as the browser must ask for it. */
export const at = (path: string) => BASE + path

/** The pages of the Box gateway that manage what this app shows. They exist only behind the gateway. */
export const MANAGE =
  BASE === ""
    ? []
    : [
        { name: "Boxes", href: "/#boxes" },
        { name: "Policies", href: "/#policies" },
        { name: "Reports", href: "/#reports" },
      ]
