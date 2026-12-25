import { readFileSync } from "node:fs"
import { join } from "node:path"

import { Fleet } from "./fleet.ts"
import { createHub } from "./hub.ts"
import { RevisionStore } from "./revisions.ts"
import { StatusStore } from "./status-store.ts"

const SAVE_EVERY_MS = 1_000

const root = join(import.meta.dirname, "..")
const port = Number(process.env.HUB_PORT ?? 4318)
const host = process.env.HUB_HOST ?? "127.0.0.1"

const data = process.env.HUB_DATA ?? join(root, "data")

const store = new RevisionStore(
  data,
  readFileSync(join(root, "policy", "base.dw"), "utf8")
)
const status = new StatusStore(data)
const fleet = new Fleet()
fleet.restore(status.load())
const save = () => status.save(fleet.status())
setInterval(save, SAVE_EVERY_MS)
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    save()
    process.exit(0)
  })
}

createHub(fleet, store).listen(port, host, () => {
  console.log(`hub: OTLP and API on http://${host}:${port}`)
  console.log(`hub: policy ${store.current.fileName}`)
})
