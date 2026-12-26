import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'client',
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3001',
      '/socket.io': { target: 'http://localhost:3001', ws: true },
    },
  },
  build: {
    outDir: '../dist/client',
    emptyOutDir: true,
    // School Macs are often several macOS versions behind.
    target: ['safari14', 'chrome87', 'firefox90'],
  },
})
