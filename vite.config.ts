import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const hub = `http://127.0.0.1:${process.env.HUB_PORT ?? 4318}`

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": resolve(import.meta.dirname, "./src") } },
  server: { port: 5188, strictPort: true, proxy: { "/api": hub } },
})
