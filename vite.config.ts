import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const { HUB_PORT = 4318, ADVICE_PORT = HUB_PORT } = process.env
const at = (port: string | number) => `http://127.0.0.1:${port}`

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": resolve(import.meta.dirname, "./src") } },
  server: {
    port: 5188,
    strictPort: true,
    proxy: { "/api/change": at(ADVICE_PORT), "/api": at(HUB_PORT) },
  },
})
