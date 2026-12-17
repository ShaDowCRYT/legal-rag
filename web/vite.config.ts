import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The API runs on port 3300 (see the ports block in AGENTS.md).
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': 'http://localhost:3300',
    },
  },
})
