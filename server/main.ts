import { readFileSync } from "node:fs"
import { join } from "node:path"

import { Fleet } from "./fleet.ts"
import { createHub } from "./hub.ts"
import { RevisionStore } from "./revisions.ts"

const root = join(import.meta.dirname, "..")
const port = Number(process.env.HUB_PORT ?? 4318)
const host = process.env.HUB_HOST ?? "127.0.0.1"

const store = new RevisionStore(
  process.env.HUB_DATA ?? join(root, "data"),
  readFileSync(join(root, "policy", "base.dw"), "utf8")
)
createHub(new Fleet(), store).listen(port, host, () => {
  console.log(`hub: OTLP and API on http://${host}:${port}`)
  console.log(`hub: policy ${store.current.fileName}`)
})
