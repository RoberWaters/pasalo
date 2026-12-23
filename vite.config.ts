import type { Server } from 'node:http'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { attachSignaling, handleLan } from './server/signaling.ts'

// En desarrollo, la señalización vive dentro del servidor de Vite: un solo comando y un solo puerto.
const signaling: Plugin = {
  name: 'signaling',
  apply: 'serve',
  configureServer(vite) {
    if (vite.httpServer) attachSignaling(vite.httpServer as Server)
    vite.middlewares.use('/api/lan', (req, res) => void handleLan(req, res))
  },
}

export default defineConfig({
  plugins: [react(), signaling],
  server: { host: true, port: 5173, strictPort: true },
})
